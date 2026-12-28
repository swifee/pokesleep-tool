import { describe, expect, it } from "vitest";
import {
	QUICK_SIM_OPTIMIZER_MAX_UNITS,
	QUICK_SIM_OPTIMIZER_TOTAL_UNITS,
} from "../types/QuickSimOptimizerTypes";
import {
	buildSoloUnits,
	countFullCandidates,
	generateNeighborPercents,
	generateNeighborUnits,
	isPercentsWithinExclusiveGroups,
	isWithinExclusiveGroups,
	percentsKey,
	type QuickSimSoloTable,
	selectTopCandidatesBySurrogate,
	selectTopPercentCandidatesBySurrogate,
	surrogateScore,
	surrogateScoreForPercents,
	unitsKey,
	unitsToPercents,
	validateQuickSimOptimizerUsageConstraints,
} from "./QuickSimOptimizerCandidates";

/** 合計 totalUnits の全候補を素朴に列挙する（テストの正解用） */
function enumerateAll(
	memberCount: number,
	totalUnits: number,
	maxUnits: number,
): number[][] {
	const result: number[][] = [];
	const current: number[] = [];
	const visit = (index: number, remaining: number): void => {
		if (index === memberCount) {
			if (remaining === 0) {
				result.push([...current]);
			}
			return;
		}
		for (let units = 0; units <= Math.min(maxUnits, remaining); units++) {
			current.push(units);
			visit(index + 1, remaining - units);
			current.pop();
		}
	};
	visit(0, totalUnits);
	return result;
}

function buildConcaveSoloTable(weights: readonly number[]): QuickSimSoloTable {
	return weights.map((weight) =>
		Array.from({ length: QUICK_SIM_OPTIMIZER_MAX_UNITS + 1 }, (_, units) =>
			Math.round(weight * (units * 100 - units * units * 8)),
		),
	);
}

describe("QuickSimOptimizerCandidates", () => {
	it("converts units to percents with the 20% step", () => {
		expect(unitsToPercents([0, 1, 5])).toEqual([0, 20, 100]);
		expect(unitsKey([0, 1, 5])).toBe("0,1,5");
	});

	it("builds solo candidates", () => {
		expect(buildSoloUnits(4, 2, 3)).toEqual([0, 0, 3, 0]);
	});

	it("counts the full-usage candidates", () => {
		expect(countFullCandidates(5)).toBe(1);
		expect(countFullCandidates(6)).toBe(252);
		expect(countFullCandidates(7)).toBe(6538);
		expect(countFullCandidates(8)).toBe(82384);
		expect(countFullCandidates(6)).toBe(
			enumerateAll(
				6,
				QUICK_SIM_OPTIMIZER_TOTAL_UNITS,
				QUICK_SIM_OPTIMIZER_MAX_UNITS,
			).length,
		);
	});

	it("selects the same top candidates as a brute-force ranking", () => {
		const soloTable = buildConcaveSoloTable([1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4]);
		const limit = 50;
		const selected = selectTopCandidatesBySurrogate(soloTable, limit);
		const expected = enumerateAll(
			7,
			QUICK_SIM_OPTIMIZER_TOTAL_UNITS,
			QUICK_SIM_OPTIMIZER_MAX_UNITS,
		)
			.map((units) => ({ units, score: surrogateScore(soloTable, units) }))
			.sort((left, right) => right.score - left.score);

		expect(selected).toHaveLength(limit);
		for (const units of selected) {
			expect(units).toHaveLength(7);
			expect(units.reduce((sum, value) => sum + value, 0)).toBe(
				QUICK_SIM_OPTIMIZER_TOTAL_UNITS,
			);
		}
		const selectedScores = selected.map((units) =>
			surrogateScore(soloTable, units),
		);
		expect(selectedScores).toEqual(
			expected.slice(0, limit).map((entry) => entry.score),
		);
		expect(unitsKey(selected[0])).toBe(unitsKey(expected[0].units));
	});

	it("returns every candidate when the limit exceeds the candidate count", () => {
		const soloTable = buildConcaveSoloTable([1, 1, 1, 1, 1, 1]);
		const selected = selectTopCandidatesBySurrogate(soloTable, 10_000);
		expect(selected).toHaveLength(252);
		expect(new Set(selected.map(unitsKey)).size).toBe(252);
	});

	it("keeps the search tractable for twelve members", () => {
		const weights = Array.from({ length: 12 }, (_, index) => 1 - index * 0.05);
		const soloTable = buildConcaveSoloTable(weights);
		const start = performance.now();
		const selected = selectTopCandidatesBySurrogate(soloTable, 2000);
		const elapsed = performance.now() - start;
		expect(selected).toHaveLength(2000);
		expect(elapsed).toBeLessThan(5000);
		const scores = selected.map((units) => surrogateScore(soloTable, units));
		for (let index = 1; index < scores.length; index++) {
			expect(scores[index]).toBeLessThanOrEqual(scores[index - 1]);
		}
	});

	it("returns nothing when the total cannot be reached", () => {
		const soloTable = buildConcaveSoloTable([1, 1, 1]);
		expect(selectTopCandidatesBySurrogate(soloTable, 10)).toEqual([]);
		expect(selectTopCandidatesBySurrogate([], 10)).toEqual([]);
		expect(selectTopCandidatesBySurrogate(soloTable, 0)).toEqual([]);
	});

	it("generates single-unit moves and swaps without duplicates", () => {
		const neighbors = generateNeighborUnits([5, 3, 0]);
		const keys = neighbors.map(unitsKey);
		expect(new Set(keys).size).toBe(keys.length);
		expect(keys).toContain("4,4,0");
		expect(keys).toContain("4,3,1");
		expect(keys).toContain("5,2,1");
		expect(keys).toContain("3,5,0");
		expect(keys).toContain("0,3,5");
		expect(keys).toContain("5,0,3");
		expect(keys).not.toContain("5,3,0");
		expect(keys).not.toContain("6,2,0");
		for (const units of neighbors) {
			expect(units.reduce((sum, value) => sum + value, 0)).toBe(8);
			expect(Math.max(...units)).toBeLessThanOrEqual(
				QUICK_SIM_OPTIMIZER_MAX_UNITS,
			);
		}
	});
});

describe("QuickSimOptimizerCandidates with exclusive groups", () => {
	it("checks the unit total of every exclusive group", () => {
		expect(isWithinExclusiveGroups([5, 0, 3, 2], [[0, 1]])).toBe(true);
		expect(isWithinExclusiveGroups([5, 1, 3, 2], [[0, 1]])).toBe(false);
		expect(
			isWithinExclusiveGroups(
				[2, 3, 2, 1],
				[
					[0, 1],
					[1, 2, 3],
				],
			),
		).toBe(false);
		expect(isWithinExclusiveGroups([2, 3, 2, 1], [])).toBe(true);
		expect(isWithinExclusiveGroups([2, 3, 2, 1], [[0, 1]], 4)).toBe(false);
	});

	it("screens only candidates whose exclusive groups fit into one lane", () => {
		const soloTable = buildConcaveSoloTable([1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4]);
		const exclusiveGroups = [
			[0, 1],
			[1, 6],
		];
		const limit = 40;
		const selected = selectTopCandidatesBySurrogate(
			soloTable,
			limit,
			QUICK_SIM_OPTIMIZER_TOTAL_UNITS,
			QUICK_SIM_OPTIMIZER_MAX_UNITS,
			exclusiveGroups,
		);
		const expected = enumerateAll(
			7,
			QUICK_SIM_OPTIMIZER_TOTAL_UNITS,
			QUICK_SIM_OPTIMIZER_MAX_UNITS,
		)
			.filter((units) => isWithinExclusiveGroups(units, exclusiveGroups))
			.map((units) => ({ units, score: surrogateScore(soloTable, units) }))
			.sort((left, right) => right.score - left.score);

		expect(selected).toHaveLength(limit);
		for (const units of selected) {
			expect(units[0] + units[1]).toBeLessThanOrEqual(
				QUICK_SIM_OPTIMIZER_MAX_UNITS,
			);
			expect(units[1] + units[6]).toBeLessThanOrEqual(
				QUICK_SIM_OPTIMIZER_MAX_UNITS,
			);
		}
		expect(selected.map((units) => surrogateScore(soloTable, units))).toEqual(
			expected.slice(0, limit).map((entry) => entry.score),
		);
		// 制約なしの最良候補（先頭 2 匹が 5 単位ずつ）は除かれている
		expect(selected.map(unitsKey)).not.toContain(
			unitsKey(selectTopCandidatesBySurrogate(soloTable, 1)[0]),
		);
	});

	it("keeps the constrained search tractable for twelve members", () => {
		const weights = Array.from({ length: 12 }, (_, index) => 1 - index * 0.05);
		const soloTable = buildConcaveSoloTable(weights);
		const start = performance.now();
		const selected = selectTopCandidatesBySurrogate(
			soloTable,
			2000,
			QUICK_SIM_OPTIMIZER_TOTAL_UNITS,
			QUICK_SIM_OPTIMIZER_MAX_UNITS,
			[
				[0, 1, 2],
				[0, 1, 3],
			],
		);
		const elapsed = performance.now() - start;
		expect(selected).toHaveLength(2000);
		expect(elapsed).toBeLessThan(5000);
		for (const units of selected) {
			expect(units[0] + units[1] + units[2]).toBeLessThanOrEqual(5);
			expect(units[0] + units[1] + units[3]).toBeLessThanOrEqual(5);
		}
	});

	it("drops neighbors that break an exclusive group", () => {
		const neighbors = generateNeighborUnits(
			[3, 2, 3],
			QUICK_SIM_OPTIMIZER_MAX_UNITS,
			[[0, 1]],
		);
		const keys = neighbors.map(unitsKey);
		expect(keys).toContain("2,2,4");
		expect(keys).toContain("3,1,4");
		expect(keys).toContain("2,3,3");
		expect(keys).not.toContain("4,2,2");
		expect(keys).not.toContain("3,3,2");
		for (const units of neighbors) {
			expect(units[0] + units[1]).toBeLessThanOrEqual(5);
		}
	});
});

describe("QuickSimOptimizerCandidates with 16 members and fixed percents", () => {
	it("keeps the search fast and exact for sixteen members including near-tied weights", () => {
		const weights = Array.from({ length: 16 }, (_, index) => 1 - index * 0.01);
		const soloTable = buildConcaveSoloTable(weights);
		const start = performance.now();
		const selected = selectTopCandidatesBySurrogate(soloTable, 2000);
		const elapsed = performance.now() - start;
		expect(selected).toHaveLength(2000);
		expect(elapsed).toBeLessThan(2000);
		const scores = selected.map((units) => surrogateScore(soloTable, units));
		for (let index = 1; index < scores.length; index++) {
			expect(scores[index]).toBeLessThanOrEqual(scores[index - 1]);
		}
	});

	it("handles sixteen identical members without stalling", () => {
		const weights = Array.from({ length: 16 }, () => 1);
		const soloTable = buildConcaveSoloTable(weights);
		const start = performance.now();
		const selected = selectTopCandidatesBySurrogate(soloTable, 2000);
		const elapsed = performance.now() - start;
		expect(selected).toHaveLength(2000);
		expect(elapsed).toBeLessThan(1000);
	});

	it("handles sixteen members with exclusive groups quickly", () => {
		const weights = Array.from({ length: 16 }, (_, index) => 1 - index * 0.03);
		const soloTable = buildConcaveSoloTable(weights);
		const start = performance.now();
		const selected = selectTopCandidatesBySurrogate(
			soloTable,
			2000,
			QUICK_SIM_OPTIMIZER_TOTAL_UNITS,
			QUICK_SIM_OPTIMIZER_MAX_UNITS,
			[
				[0, 1, 2],
				[0, 1, 3],
			],
		);
		const elapsed = performance.now() - start;
		expect(selected).toHaveLength(2000);
		expect(elapsed).toBeLessThan(2000);
		for (const units of selected) {
			expect(units[0] + units[1] + units[2]).toBeLessThanOrEqual(5);
			expect(units[0] + units[1] + units[3]).toBeLessThanOrEqual(5);
		}
	});

	it("allows values at or above the minimum (e.g. 40% lock allows 40/60/80/100 and never below 40)", () => {
		// メンバー5（最弱）を 40% 下限固定、メンバー0（最強）を 40% 下限固定
		const soloTable = buildConcaveSoloTable([1, 0.9, 0.8, 0.7, 0.6, 0.2]);
		const minPercents = [40, 0, 0, 0, 0, 40];
		const selected = selectTopPercentCandidatesBySurrogate(
			soloTable,
			50,
			minPercents,
		);
		expect(selected.length).toBeGreaterThan(0);
		for (const percents of selected) {
			expect(percents[0]).toBeGreaterThanOrEqual(40);
			expect(percents[5]).toBeGreaterThanOrEqual(40);
			expect(percents.reduce((sum, p) => sum + p, 0)).toBe(500);
		}
		// 強いメンバー0は 40% だけでなく 60%・80%・100% も選ばれる
		expect(selected.some((percents) => percents[0] === 100)).toBe(true);
		expect(selected.some((percents) => percents[0] === 80)).toBe(true);
		expect(selected.some((percents) => percents[5] === 40)).toBe(true);
		// 最上位ではメンバー0が 100%・メンバー5が 40% 付近になる
		expect(selected[0][0]).toBe(100);
		const scores = selected.map((p) => surrogateScoreForPercents(soloTable, p));
		for (let index = 1; index < scores.length; index++) {
			expect(scores[index]).toBeLessThanOrEqual(scores[index - 1]);
		}
	});

	it("supports non-20% minimum percentages (e.g. 35%) and keeps total at 500%", () => {
		// 7匹中、メンバー0を 35% 下限固定、メンバー6を 100% 下限固定
		const soloTable = buildConcaveSoloTable([1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4]);
		const minPercents = [35, 0, 0, 0, 0, 0, 100];
		const selected = selectTopPercentCandidatesBySurrogate(
			soloTable,
			30,
			minPercents,
		);
		expect(selected.length).toBeGreaterThan(0);
		for (const percents of selected) {
			expect(percents[0]).toBeGreaterThanOrEqual(35);
			expect(percents[6]).toBe(100);
			expect(percents.reduce((sum, p) => sum + p, 0)).toBe(500);
		}
		// 強いメンバー0は 35% + 60% + 5% = 100% まで選ばれる
		expect(selected.some((percents) => percents[0] === 100)).toBe(true);
		const scores = selected.map((p) => surrogateScoreForPercents(soloTable, p));
		for (let index = 1; index < scores.length; index++) {
			expect(scores[index]).toBeLessThanOrEqual(scores[index - 1]);
		}
	});

	it("enforces exclusive groups with minimum percentages in percent units", () => {
		// メンバー0を 35% 下限固定、メンバー1は同じ排他グループ → 合計 100% 以下かつメンバー0は 35% 以上
		const soloTable = buildConcaveSoloTable([0.5, 0.95, 0.8, 0.7, 0.6, 0.5]);
		const minPercents = [35, 0, 0, 0, 0, 0];
		const exclusiveGroups = [[0, 1]];
		const selected = selectTopPercentCandidatesBySurrogate(
			soloTable,
			50,
			minPercents,
			500,
			20,
			100,
			exclusiveGroups,
		);
		expect(selected.length).toBeGreaterThan(0);
		for (const percents of selected) {
			expect(percents[0]).toBeGreaterThanOrEqual(35);
			expect(percents[1]).toBeLessThanOrEqual(65);
			expect(isPercentsWithinExclusiveGroups(percents, exclusiveGroups)).toBe(
				true,
			);
			expect(percents.reduce((sum, p) => sum + p, 0)).toBe(500);
		}
		expect(selected.some((percents) => percents[1] === 65)).toBe(true);
	});

	it("generates neighbors respecting lower bounds while allowing increases above the minimum", () => {
		// メンバー0は 40% 下限固定（現在 40%）、メンバー1は 40% 下限固定（現在 60%）
		const minPercents = [40, 40, 0, 0, 0, 0];
		const start = [40, 60, 100, 100, 100, 100];
		const neighbors = generateNeighborPercents(start, minPercents);
		const keys = neighbors.map(percentsKey);
		expect(new Set(keys).size).toBe(keys.length);
		for (const candidate of neighbors) {
			expect(candidate[0]).toBeGreaterThanOrEqual(40);
			expect(candidate[1]).toBeGreaterThanOrEqual(40);
			expect(candidate.reduce((sum, p) => sum + p, 0)).toBe(500);
		}
		// メンバー0 (40%) を 20% へ下げる近傍は作られない
		expect(neighbors.some((c) => c[0] < 40)).toBe(false);
		// メンバー0 (40%) を 60% へ上げる近傍・メンバー1 (60%) を 40% へ下げる近傍は作られる
		expect(keys).toContain("60,40,100,100,100,100");
		expect(keys).toContain("60,60,80,100,100,100");
		expect(keys).toContain("40,80,80,100,100,100");
		// 端数移動の検証: 下限 50% のメンバー0が現在 60%（超過端数10%）のとき他メンバーへ 10% 移せる
		const remNeighbors = generateNeighborPercents(
			[60, 100, 100, 100, 80, 60],
			[50, 0, 0, 0, 0, 0],
		);
		expect(remNeighbors.map(percentsKey)).toContain("50,100,100,100,90,60");
	});

	it("validates member count and minimum usage constraints", () => {
		const mk = (min?: number) => ({
			pokemonId: 1,
			usageMode: "even" as const,
			...(min !== undefined ? { minUsagePercent: min } : {}),
		});
		expect(
			validateQuickSimOptimizerUsageConstraints(
				Array.from({ length: 5 }, () => mk()),
			),
		).toBe("memberCount");
		expect(
			validateQuickSimOptimizerUsageConstraints(
				Array.from({ length: 16 }, () => mk()),
			),
		).toBeNull();
		expect(
			validateQuickSimOptimizerUsageConstraints(
				Array.from({ length: 17 }, () => mk()),
			),
		).toBe("memberCount");
		// 4匹100%固定 + 1匹40%下限固定 + 1匹未固定 は有効
		expect(
			validateQuickSimOptimizerUsageConstraints([
				mk(100),
				mk(100),
				mk(100),
				mk(100),
				mk(40),
				mk(),
			]),
		).toBeNull();
		// 0% 下限固定は 0% 以上なので 6 匹あれば有効
		expect(
			validateQuickSimOptimizerUsageConstraints([
				mk(0),
				mk(),
				mk(),
				mk(),
				mk(),
				mk(),
			]),
		).toBeNull();
		// 下限合計が 500% 超過
		expect(
			validateQuickSimOptimizerUsageConstraints([
				mk(100),
				mk(100),
				mk(100),
				mk(100),
				mk(100),
				mk(20),
			]),
		).toBe("fixedUsageExceeded");
		// 下限固定したとくべつなポケモン同士が 100% 超過
		expect(
			validateQuickSimOptimizerUsageConstraints(
				[mk(60), mk(60), mk(), mk(), mk(), mk()],
				[[0, 1]],
			),
		).toBe("fixedExclusiveExceeded");
		// 下限合計がちょうど 500%（残り枠 0）
		expect(
			validateQuickSimOptimizerUsageConstraints([
				mk(100),
				mk(100),
				mk(100),
				mk(100),
				mk(100),
				mk(),
			]),
		).toBe("noRemainingUsage");
	});
});
