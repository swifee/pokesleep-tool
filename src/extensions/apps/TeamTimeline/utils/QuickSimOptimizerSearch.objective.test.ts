import { describe, expect, it } from "vitest";
import type {
	QuickSimCandidateEvaluation,
	QuickSimOptimizerEvaluateOptions,
	QuickSimOptimizerEvaluator,
	QuickSimOptimizerMember,
	QuickSimOptimizerPercents,
} from "../types/QuickSimOptimizerTypes";
import { runQuickSimOptimization } from "./QuickSimOptimizerSearch";

function createMembers(count: number): QuickSimOptimizerMember[] {
	return Array.from({ length: count }, (_, index) => ({
		pokemonId: index + 1,
		usageMode: "even",
	}));
}

describe("QuickSimOptimizerSearch objective modes", () => {
	it("objective='dreamShards' のときはEPではなくゆめのかけら最大の起用率を1位に選ぶ", async () => {
		const members = createMembers(6);
		// メンバー0〜4は高EP・低かけら、メンバー5は低EPだが高ゆめのかけら（マルノーム等を想定）
		const evaluator: QuickSimOptimizerEvaluator = {
			async evaluate(
				candidates: readonly QuickSimOptimizerPercents[],
				seeds: readonly number[],
				_options: QuickSimOptimizerEvaluateOptions,
			): Promise<QuickSimCandidateEvaluation[]> {
				return candidates.map((percents) => {
					const ep =
						(percents[0] +
							percents[1] +
							percents[2] +
							percents[3] +
							percents[4]) *
							100 +
						percents[5] * 10;
					const dreamShards =
						(percents[0] +
							percents[1] +
							percents[2] +
							percents[3] +
							percents[4]) *
							5 +
						percents[5] * 200;
					const researchExp = ep * 0.5;
					return {
						percents: [...percents],
						epBySeed: seeds.map(() => ep),
						dreamShardsBySeed: seeds.map(() => dreamShards),
						researchExpBySeed: seeds.map(() => researchExp),
						excluded: false,
						usesSleepSwaps: false,
						unmetPokemonIds: [],
						swapsPerDay: 0,
					};
				});
			},
		};

		const result = await runQuickSimOptimization({
			members,
			currentPercents: [100, 100, 100, 100, 100, 0],
			evaluator,
			baseSeed: 1,
			target: "usage",
			objective: "dreamShards",
		});

		expect(result.objective).toBe("dreamShards");
		expect(result.entries.length).toBeGreaterThan(0);
		// メンバー5（index 5）を100%起用する候補が1位になる
		expect(result.entries[0].percents[5]).toBe(100);
		expect(result.entries[0].meanDreamShards).toBeGreaterThan(
			result.current?.meanDreamShards ?? 0,
		);
	});

	it("objective='researchExp' のときはリサーチEXP最大の起用率を1位に選ぶ", async () => {
		const members = createMembers(6);
		// メンバー5がリサーチEXPボーナス持ち等でEXPを大きく伸ばす想定
		const evaluator: QuickSimOptimizerEvaluator = {
			async evaluate(
				candidates: readonly QuickSimOptimizerPercents[],
				seeds: readonly number[],
				_options: QuickSimOptimizerEvaluateOptions,
			): Promise<QuickSimCandidateEvaluation[]> {
				return candidates.map((percents) => {
					const ep =
						(percents[0] +
							percents[1] +
							percents[2] +
							percents[3] +
							percents[4]) *
							100 +
						percents[5] * 20;
					const researchExp =
						(percents[0] +
							percents[1] +
							percents[2] +
							percents[3] +
							percents[4]) *
							10 +
						percents[5] * 150;
					const dreamShards = ep * 0.8;
					return {
						percents: [...percents],
						epBySeed: seeds.map(() => ep),
						dreamShardsBySeed: seeds.map(() => dreamShards),
						researchExpBySeed: seeds.map(() => researchExp),
						excluded: false,
						usesSleepSwaps: false,
						unmetPokemonIds: [],
						swapsPerDay: 0,
					};
				});
			},
		};

		const result = await runQuickSimOptimization({
			members,
			currentPercents: [100, 100, 100, 100, 100, 0],
			evaluator,
			baseSeed: 1,
			target: "usage",
			objective: "researchExp",
			memberResearchBonusFlags: members.map((_, index) => ({
				hasDreamShardBonus: false,
				hasResearchExpBonus: index === 5,
			})),
		});

		expect(result.objective).toBe("researchExp");
		expect(result.entries[0].percents[5]).toBe(100);
		expect(result.entries[0].meanResearchExp).toBeGreaterThan(
			result.current?.meanResearchExp ?? 0,
		);
	});
});
