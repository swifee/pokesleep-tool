/**
 * QuickSimOptimizerCandidates.ts
 * 起用率最適化の候補（メンバー順の単位数・起用率%）を扱う純粋関数。
 *
 * - 単位数 1 = 刻み（20%）。合計 500% になるよう各メンバーへ配分する。
 * - 一部メンバーに下限起用率（minPercents）が指定されている場合、各メンバーは
 *   「minPercents[i] 以上・100% 以下」の範囲で選ばれる（未満にはしない）。
 *   下限の合計を除いた残り起用率を 20% 刻みで上乗せ配分し、残り起用率が 20% の倍数でない
 *   ときは、上乗せ余地のあるメンバーのうち 1 匹に端数（1〜19%）を加えて合計を 500% に保つ。
 * - 単体 EP 表（メンバーごと・単位数ごとの単独 EP）の和を代理スコアとして、
 *   残余最大スコアの上界（suffixBest）を使った最良優先探索（A*）で上位 K 件を厳密に取り出す。
 *   16 体でも実用的な時間で終わるよう、排他グループ所属メンバーを先頭に、その他をスコア降順に
 *   並べて探索する。
 * - 局所探索の近傍は「下限を守った 1 刻み移動」「下限を守った 2 匹の起用率入れ替え」
 *   「下限超過分の端数移動」。
 * - 同時に編成できないメンバーの組（とくべつなポケモン）は、組の合計起用率が
 *   1 匹分（100%）を超える候補を生成しない。
 */

import {
	isQuickSimOptimizerMemberCountSupported,
	QUICK_SIM_OPTIMIZER_MAX_UNITS,
	QUICK_SIM_OPTIMIZER_STEP_PERCENT,
	QUICK_SIM_OPTIMIZER_TOTAL_UNITS,
	type QuickSimOptimizerExclusiveGroups,
	type QuickSimOptimizerMember,
	type QuickSimOptimizerPercents,
} from "../types/QuickSimOptimizerTypes";
import {
	QUICK_SIM_MAX_USAGE_PERCENT,
	QUICK_SIM_TOTAL_USAGE_LIMIT_PERCENT,
} from "../types/QuickSimTypes";
import { clampQuickSimUsagePercent } from "./QuickSimScheduler";

/** 候補: メンバー順の単位数 */
export type QuickSimOptimizerUnits = readonly number[];

/** 単体 EP 表。soloTable[memberIndex][units] = 単独で置いたときの平均 EP（units=0 は 0） */
export type QuickSimSoloTable = readonly (readonly number[])[];

/** 起用率最適化を実行できない理由 */
export type QuickSimOptimizerUsageConstraintError =
	| "memberCount"
	| "fixedUsageExceeded"
	| "fixedExclusiveExceeded"
	| "noRemainingUsage";

export function unitsToPercents(units: QuickSimOptimizerUnits): number[] {
	return units.map((unit) => unit * QUICK_SIM_OPTIMIZER_STEP_PERCENT);
}

/** 評価結果のキャッシュなどに使うキー */
export function percentsKey(percents: QuickSimOptimizerPercents): string {
	return percents.join(",");
}

export function unitsKey(units: QuickSimOptimizerUnits): string {
	return units.join(",");
}

/** メンバー index だけを units 単位で起用する候補（単体 EP 表の作成用） */
export function buildSoloUnits(
	memberCount: number,
	memberIndex: number,
	units: number,
): number[] {
	const result: number[] = Array.from({ length: memberCount }, () => 0);
	result[memberIndex] = units;
	return result;
}

/**
 * 同時に編成できない組の合計単位数が上限以内か。
 * 組のメンバーは同じ時刻に編成できないので、合計が 1 匹分（maxUnits）を超えると
 * どう並べても起用率を満たせない。
 */
export function isWithinExclusiveGroups(
	units: QuickSimOptimizerUnits,
	exclusiveGroups: QuickSimOptimizerExclusiveGroups,
	maxUnits: number = QUICK_SIM_OPTIMIZER_MAX_UNITS,
): boolean {
	return isPercentsWithinExclusiveGroups(units, exclusiveGroups, maxUnits);
}

/**
 * 同時に編成できない組の合計起用率（%）が上限以内か。
 */
export function isPercentsWithinExclusiveGroups(
	percents: QuickSimOptimizerPercents,
	exclusiveGroups: QuickSimOptimizerExclusiveGroups,
	maxPercent: number = QUICK_SIM_MAX_USAGE_PERCENT,
): boolean {
	return exclusiveGroups.every((group) => {
		let total = 0;
		for (const memberIndex of group) {
			total += percents[memberIndex] ?? 0;
		}
		return total <= maxPercent;
	});
}

/**
 * 起用率の最適化を実行できる条件（メンバー数・下限固定の整合性・探索余地）を検証する。
 * 問題なければ null を返す。
 */
export function validateQuickSimOptimizerUsageConstraints(
	members: readonly QuickSimOptimizerMember[],
	exclusiveGroups: QuickSimOptimizerExclusiveGroups = [],
): QuickSimOptimizerUsageConstraintError | null {
	const memberCount = members.length;
	if (!isQuickSimOptimizerMemberCountSupported(memberCount)) {
		return "memberCount";
	}
	const minPercents = members.map((member) =>
		member.minUsagePercent === undefined
			? 0
			: clampQuickSimUsagePercent(member.minUsagePercent),
	);
	let minTotal = 0;
	for (const minPercent of minPercents) {
		minTotal += minPercent;
	}
	if (minTotal > QUICK_SIM_TOTAL_USAGE_LIMIT_PERCENT) {
		return "fixedUsageExceeded";
	}
	for (const group of exclusiveGroups) {
		let groupMin = 0;
		for (const memberIndex of group) {
			groupMin += minPercents[memberIndex] ?? 0;
		}
		if (groupMin > QUICK_SIM_MAX_USAGE_PERCENT) {
			return "fixedExclusiveExceeded";
		}
	}
	if (minTotal >= QUICK_SIM_TOTAL_USAGE_LIMIT_PERCENT) {
		return "noRemainingUsage";
	}
	return null;
}

/** 単体 EP 表の線形補間（刻みの途中の起用率に対する代理スコア） */
function interpolatedSoloScoreForPercent(
	soloRow: readonly number[],
	percent: number,
	stepPercent: number,
): number {
	if (percent <= 0 || stepPercent <= 0) {
		return 0;
	}
	const units = Math.floor(percent / stepPercent);
	const remainder = percent - units * stepPercent;
	const base = soloRow[units] ?? 0;
	if (remainder <= 0) {
		return base;
	}
	const next = soloRow[units + 1] ?? base;
	return base + ((next - base) * remainder) / stepPercent;
}

/** 代理スコア: 単体 EP の和（単位数配列向け） */
export function surrogateScore(
	soloTable: QuickSimSoloTable,
	units: QuickSimOptimizerUnits,
): number {
	let score = 0;
	for (let index = 0; index < units.length; index++) {
		score += soloTable[index][units[index]] ?? 0;
	}
	return score;
}

/** 代理スコア: 単体 EP の和（起用率% 配列向け。刻み途中は線形補間） */
export function surrogateScoreForPercents(
	soloTable: QuickSimSoloTable,
	percents: QuickSimOptimizerPercents,
	stepPercent: number = QUICK_SIM_OPTIMIZER_STEP_PERCENT,
): number {
	let score = 0;
	for (let index = 0; index < percents.length; index++) {
		score += interpolatedSoloScoreForPercent(
			soloTable[index] ?? [],
			percents[index] ?? 0,
			stepPercent,
		);
	}
	return score;
}

interface VariableMemberSpec {
	memberIndex: number;
	minPercent: number;
	headroom: number;
	maxAddUnits: number;
	maxRemAddUnits: number;
	soloRow: readonly number[];
}

interface SearchNode {
	pos: number;
	remainingUnits: number;
	needRemainder: number;
	score: number;
	bound: number;
	assignedAddPercent: number;
	parent: SearchNode | null;
	groupUsed: number[] | null;
}

/**
 * 上界（bound）が大きいノードを根に持つ最大二分ヒープ。
 * 同点時は深いノード（pos が大きい＝ゴールに近いノード）を優先して展開することで、
 * スコアが並んだケースでも一直線にゴールへ到達させる。
 */
class MaxBoundHeap {
	private readonly items: SearchNode[] = [];

	get size(): number {
		return this.items.length;
	}

	private isHigher(left: SearchNode, right: SearchNode): boolean {
		if (left.bound !== right.bound) {
			return left.bound > right.bound;
		}
		return left.pos > right.pos;
	}

	push(node: SearchNode): void {
		this.items.push(node);
		let index = this.items.length - 1;
		while (index > 0) {
			const parent = (index - 1) >> 1;
			if (!this.isHigher(this.items[index], this.items[parent])) {
				break;
			}
			[this.items[parent], this.items[index]] = [
				this.items[index],
				this.items[parent],
			];
			index = parent;
		}
	}

	pop(): SearchNode | undefined {
		const top = this.items[0];
		const last = this.items.pop();
		if (last === undefined || this.items.length === 0) {
			return top;
		}
		this.items[0] = last;
		let index = 0;
		for (;;) {
			const left = index * 2 + 1;
			const right = left + 1;
			let best = index;
			if (
				left < this.items.length &&
				this.isHigher(this.items[left], this.items[best])
			) {
				best = left;
			}
			if (
				right < this.items.length &&
				this.isHigher(this.items[right], this.items[best])
			) {
				best = right;
			}
			if (best === index) {
				break;
			}
			[this.items[best], this.items[index]] = [
				this.items[index],
				this.items[best],
			];
			index = best;
		}
		return top;
	}
}

/**
 * 可変メンバー pos 以降で残り remainingUnits 単位（と端数 needRemainder）を
 * 使い切るときの代理スコアの最大値。到達できない状態は -Infinity。
 */
function buildVariableSuffixBest(
	specs: readonly VariableMemberSpec[],
	baseUnits: number,
	remainderPercent: number,
	stepPercent: number,
): number[][][] {
	const count = specs.length;
	const remStates = remainderPercent > 0 ? 2 : 1;
	const suffixBest: number[][][] = Array.from({ length: count + 1 }, () =>
		Array.from({ length: baseUnits + 1 }, () =>
			Array.from({ length: remStates }, () => Number.NEGATIVE_INFINITY),
		),
	);
	suffixBest[count][0][0] = 0;
	for (let pos = count - 1; pos >= 0; pos--) {
		const spec = specs[pos];
		for (let remaining = 0; remaining <= baseUnits; remaining++) {
			const unitLimit = Math.min(spec.maxAddUnits, remaining);
			let bestNoRem = Number.NEGATIVE_INFINITY;
			for (let addUnits = 0; addUnits <= unitLimit; addUnits++) {
				const rest = suffixBest[pos + 1][remaining - addUnits][0];
				if (rest === Number.NEGATIVE_INFINITY) {
					continue;
				}
				const percent = spec.minPercent + addUnits * stepPercent;
				const value =
					rest +
					interpolatedSoloScoreForPercent(spec.soloRow, percent, stepPercent);
				if (value > bestNoRem) {
					bestNoRem = value;
				}
			}
			suffixBest[pos][remaining][0] = bestNoRem;

			if (remStates === 2) {
				let bestWithRem = Number.NEGATIVE_INFINITY;
				// このメンバーに端数を渡さない
				for (let addUnits = 0; addUnits <= unitLimit; addUnits++) {
					const rest = suffixBest[pos + 1][remaining - addUnits][1];
					if (rest === Number.NEGATIVE_INFINITY) {
						continue;
					}
					const percent = spec.minPercent + addUnits * stepPercent;
					const value =
						rest +
						interpolatedSoloScoreForPercent(spec.soloRow, percent, stepPercent);
					if (value > bestWithRem) {
						bestWithRem = value;
					}
				}
				// このメンバーに端数を渡す（minPercent + addUnits * step + remainder <= maxPercent の範囲）
				if (spec.maxRemAddUnits >= 0) {
					const remUnitLimit = Math.min(spec.maxRemAddUnits, remaining);
					for (let addUnits = 0; addUnits <= remUnitLimit; addUnits++) {
						const rest = suffixBest[pos + 1][remaining - addUnits][0];
						if (rest === Number.NEGATIVE_INFINITY) {
							continue;
						}
						const percent =
							spec.minPercent + addUnits * stepPercent + remainderPercent;
						const value =
							rest +
							interpolatedSoloScoreForPercent(
								spec.soloRow,
								percent,
								stepPercent,
							);
						if (value > bestWithRem) {
							bestWithRem = value;
						}
					}
				}
				suffixBest[pos][remaining][1] = bestWithRem;
			}
		}
	}
	return suffixBest;
}

/**
 * 代理スコア（単体 EP の和）が高い候補（メンバー順の起用率%）を上位 limit 件、
 * スコアの高い順に厳密に返す（A* 最良優先探索）。
 *
 * - minPercents[i] で各メンバーの起用率の下限（0〜maxPercent）を指定する。
 *   各メンバーは minPercents[i] 以上 maxPercent 以下の範囲で選ばれる（未満にはしない）。
 * - 下限合計を除いた残り起用率を、上乗せ余地のあるメンバーへ stepPercent 刻みで配分する。
 * - 残り起用率に stepPercent 未満の端数があるときは、上乗せ余地のあるメンバーのうち 1 匹に
 *   その端数を加算して合計を totalPercent にぴったり合わせる。
 * - 同時に編成できない組（exclusiveGroups）の合計が maxPercent を超える候補は生成しない。
 */
export function selectTopPercentCandidatesBySurrogate(
	soloTable: QuickSimSoloTable,
	limit: number,
	minPercents: readonly number[],
	totalPercent: number = QUICK_SIM_TOTAL_USAGE_LIMIT_PERCENT,
	stepPercent: number = QUICK_SIM_OPTIMIZER_STEP_PERCENT,
	maxPercent: number = QUICK_SIM_MAX_USAGE_PERCENT,
	exclusiveGroups: QuickSimOptimizerExclusiveGroups = [],
): number[][] {
	const memberCount = soloTable.length;
	if (
		memberCount === 0 ||
		limit <= 0 ||
		minPercents.length !== memberCount ||
		stepPercent <= 0
	) {
		return [];
	}

	const basePercents: number[] = Array.from({ length: memberCount }, () => 0);
	const variableIndexes: number[] = [];
	let minTotal = 0;
	for (let index = 0; index < memberCount; index++) {
		const minPercent = minPercents[index] ?? 0;
		if (minPercent < 0 || minPercent > maxPercent) {
			return [];
		}
		basePercents[index] = minPercent;
		minTotal += minPercent;
		if (minPercent < maxPercent) {
			variableIndexes.push(index);
		}
	}

	const remainingPercent = totalPercent - minTotal;
	if (remainingPercent < 0) {
		return [];
	}

	// 排他グループごとに下限の合計を差し引いた上乗せ上限を求める
	const groupCaps: number[] = [];
	for (const group of exclusiveGroups) {
		let minInGroup = 0;
		for (const memberIndex of group) {
			minInGroup += basePercents[memberIndex] ?? 0;
		}
		if (minInGroup > maxPercent) {
			return [];
		}
		groupCaps.push(maxPercent - minInGroup);
	}

	if (variableIndexes.length === 0) {
		return remainingPercent === 0 ? [basePercents] : [];
	}

	const baseUnits = Math.floor(remainingPercent / stepPercent);
	const remainderPercent = remainingPercent - baseUnits * stepPercent;
	const hasRemainder = remainderPercent > 0;
	const maxUnits = Math.floor(maxPercent / stepPercent);

	// 排他グループに属する可変メンバーを先頭に、その他は単体最大スコア降順に並べる
	const groupCountByMember = new Map<number, number>();
	exclusiveGroups.forEach((group) => {
		for (const memberIndex of group) {
			groupCountByMember.set(
				memberIndex,
				(groupCountByMember.get(memberIndex) ?? 0) + 1,
			);
		}
	});
	const orderedIndexes = [...variableIndexes].sort((left, right) => {
		const leftGroups = groupCountByMember.get(left) ?? 0;
		const rightGroups = groupCountByMember.get(right) ?? 0;
		if (leftGroups !== rightGroups) {
			return rightGroups - leftGroups;
		}
		const leftPeak = soloTable[left]?.[maxUnits] ?? 0;
		const rightPeak = soloTable[right]?.[maxUnits] ?? 0;
		return rightPeak - leftPeak;
	});

	const specs: VariableMemberSpec[] = orderedIndexes.map((memberIndex) => {
		const minPercent = basePercents[memberIndex];
		const headroom = maxPercent - minPercent;
		const maxAddUnits = Math.floor(headroom / stepPercent);
		const maxRemAddUnits =
			hasRemainder && headroom >= remainderPercent
				? Math.floor((headroom - remainderPercent) / stepPercent)
				: -1;
		return {
			memberIndex,
			minPercent,
			headroom,
			maxAddUnits,
			maxRemAddUnits,
			soloRow: soloTable[memberIndex] ?? [],
		};
	});

	const variableCount = specs.length;
	const suffixBest = buildVariableSuffixBest(
		specs,
		baseUnits,
		remainderPercent,
		stepPercent,
	);
	const initialNeedRem = hasRemainder ? 1 : 0;
	const initialBound = suffixBest[0][baseUnits][initialNeedRem];
	if (initialBound === Number.NEGATIVE_INFINITY) {
		return [];
	}

	// 可変メンバー（並び替え後 pos）が所属する排他グループの index
	const memberToPos = new Map<number, number>();
	specs.forEach((spec, pos) => {
		memberToPos.set(spec.memberIndex, pos);
	});
	const groupIndexesByPos: number[][] = Array.from(
		{ length: variableCount },
		() => [],
	);
	exclusiveGroups.forEach((group, groupIndex) => {
		for (const memberIndex of group) {
			const pos = memberToPos.get(memberIndex);
			if (pos !== undefined) {
				groupIndexesByPos[pos].push(groupIndex);
			}
		}
	});
	const hasActiveGroups = groupIndexesByPos.some((list) => list.length > 0);
	const activeGroupCount = exclusiveGroups.length;

	const heap = new MaxBoundHeap();
	heap.push({
		pos: 0,
		remainingUnits: baseUnits,
		needRemainder: initialNeedRem,
		score: 0,
		bound: initialBound,
		assignedAddPercent: 0,
		parent: null,
		groupUsed: hasActiveGroups
			? Array.from({ length: activeGroupCount }, () => 0)
			: null,
	});

	const reconstruct = (goal: SearchNode): number[] => {
		const percents = [...basePercents];
		let cursor: SearchNode | null = goal;
		while (cursor !== null && cursor.pos > 0) {
			const spec = specs[cursor.pos - 1];
			percents[spec.memberIndex] = spec.minPercent + cursor.assignedAddPercent;
			cursor = cursor.parent;
		}
		return percents;
	};

	const tryPushChild = (
		node: SearchNode,
		addUnits: number,
		takeRemainder: boolean,
	): void => {
		const pos = node.pos;
		const spec = specs[pos];
		const nextRemUnits = node.remainingUnits - addUnits;
		const nextNeedRem = takeRemainder ? 0 : node.needRemainder;
		const restBound = suffixBest[pos + 1][nextRemUnits][nextNeedRem];
		if (restBound === Number.NEGATIVE_INFINITY) {
			return;
		}
		const addPercent = takeRemainder
			? addUnits * stepPercent + remainderPercent
			: addUnits * stepPercent;
		let nextGroupUsed = node.groupUsed;
		const posGroups = groupIndexesByPos[pos];
		if (posGroups.length > 0 && node.groupUsed !== null) {
			for (const groupIndex of posGroups) {
				if (node.groupUsed[groupIndex] + addPercent > groupCaps[groupIndex]) {
					return;
				}
			}
			if (addPercent > 0) {
				nextGroupUsed = [...node.groupUsed];
				for (const groupIndex of posGroups) {
					nextGroupUsed[groupIndex] += addPercent;
				}
			}
		}
		const finalPercent = spec.minPercent + addPercent;
		const addedScore = interpolatedSoloScoreForPercent(
			spec.soloRow,
			finalPercent,
			stepPercent,
		);
		const nextScore = node.score + addedScore;
		heap.push({
			pos: pos + 1,
			remainingUnits: nextRemUnits,
			needRemainder: nextNeedRem,
			score: nextScore,
			bound: nextScore + restBound,
			assignedAddPercent: addPercent,
			parent: node,
			groupUsed: nextGroupUsed,
		});
	};

	const results: number[][] = [];
	while (results.length < limit && heap.size > 0) {
		const node = heap.pop();
		if (!node) {
			break;
		}
		if (node.pos === variableCount) {
			results.push(reconstruct(node));
			continue;
		}
		const spec = specs[node.pos];
		if (node.pos === variableCount - 1) {
			// 最後の可変メンバーは残り単位数と端数が一意に決まる
			const addUnits = node.remainingUnits;
			const takeRem = node.needRemainder === 1;
			const unitCap = takeRem ? spec.maxRemAddUnits : spec.maxAddUnits;
			if (unitCap >= 0 && addUnits <= unitCap) {
				tryPushChild(node, addUnits, takeRem);
			}
			continue;
		}
		const unitLimit = Math.min(spec.maxAddUnits, node.remainingUnits);
		for (let addUnits = unitLimit; addUnits >= 0; addUnits--) {
			tryPushChild(node, addUnits, false);
		}
		if (node.needRemainder === 1 && spec.maxRemAddUnits >= 0) {
			const remUnitLimit = Math.min(spec.maxRemAddUnits, node.remainingUnits);
			for (let addUnits = remUnitLimit; addUnits >= 0; addUnits--) {
				tryPushChild(node, addUnits, true);
			}
		}
	}
	return results;
}

/**
 * 代理スコア（単体 EP の和）が高い候補（単位数配列）を上位 limit 件、スコアの高い順に返す。
 * 合計 totalUnits 単位・各メンバー maxUnits 単位以下の候補を A* 最良優先探索で取り出す。
 * 同時に編成できない組（exclusiveGroups）の合計が maxUnits を超える枝は辿らない。
 */
export function selectTopCandidatesBySurrogate(
	soloTable: QuickSimSoloTable,
	limit: number,
	totalUnits: number = QUICK_SIM_OPTIMIZER_TOTAL_UNITS,
	maxUnits: number = QUICK_SIM_OPTIMIZER_MAX_UNITS,
	exclusiveGroups: QuickSimOptimizerExclusiveGroups = [],
): number[][] {
	return selectTopPercentCandidatesBySurrogate(
		soloTable,
		limit,
		Array.from({ length: soloTable.length }, () => 0),
		totalUnits,
		1,
		maxUnits,
		exclusiveGroups,
	);
}

/**
 * 局所探索の近傍（単位数配列向け、下限なし）。
 * - メンバー i の 1 単位をメンバー j へ移す
 * - メンバー i と j の単位数を入れ替える
 * 同時に編成できない組（exclusiveGroups）の合計が maxUnits を超える近傍は除く。
 */
export function generateNeighborUnits(
	units: QuickSimOptimizerUnits,
	maxUnits: number = QUICK_SIM_OPTIMIZER_MAX_UNITS,
	exclusiveGroups: QuickSimOptimizerExclusiveGroups = [],
): number[][] {
	return generateNeighborPercents(
		units,
		Array.from({ length: units.length }, () => 0),
		1,
		maxUnits,
		exclusiveGroups,
	);
}

/**
 * 局所探索の近傍（起用率% 配列向け、下限固定対応）。
 * 各メンバーの下限 minPercents[i] を下回らない範囲で近傍を作る:
 * - メンバー i から j へ stepPercent（20%）を移す（i が下限を下回らず j が上限を超えない）
 * - メンバー i と j の起用率を入れ替える（双方の下限を満たす場合のみ）
 * - 下限超過分に端数（stepPercent 未満の余り）を持つメンバーから別のメンバーへ端数を移す
 * 同時に編成できない組（exclusiveGroups）の合計が maxPercent を超える近傍は除く。
 */
export function generateNeighborPercents(
	percents: QuickSimOptimizerPercents,
	minPercents: readonly number[],
	stepPercent: number = QUICK_SIM_OPTIMIZER_STEP_PERCENT,
	maxPercent: number = QUICK_SIM_MAX_USAGE_PERCENT,
	exclusiveGroups: QuickSimOptimizerExclusiveGroups = [],
): number[][] {
	const count = percents.length;
	const neighbors: number[][] = [];
	const seen = new Set<string>([percentsKey(percents)]);
	const offer = (candidate: number[]): void => {
		const key = percentsKey(candidate);
		if (
			seen.has(key) ||
			!isPercentsWithinExclusiveGroups(candidate, exclusiveGroups, maxPercent)
		) {
			return;
		}
		seen.add(key);
		neighbors.push(candidate);
	};

	for (let from = 0; from < count; from++) {
		const fromPercent = percents[from];
		const fromMin = minPercents[from] ?? 0;
		const fromExcess = fromPercent - fromMin;
		const fromRemainder = fromExcess > 0 ? fromExcess % stepPercent : 0;
		for (let to = 0; to < count; to++) {
			if (from === to) {
				continue;
			}
			const toPercent = percents[to];
			const toMin = minPercents[to] ?? 0;
			// 1 刻み移動（下限と上限を守る）
			if (
				fromPercent - stepPercent >= fromMin &&
				toPercent + stepPercent <= maxPercent
			) {
				const moved = [...percents];
				moved[from] = fromPercent - stepPercent;
				moved[to] = toPercent + stepPercent;
				offer(moved);
			}
			// 2 匹の起用率入れ替え（双方の下限を守る）
			if (
				from < to &&
				fromPercent !== toPercent &&
				toPercent >= fromMin &&
				fromPercent >= toMin
			) {
				const swapped = [...percents];
				swapped[from] = toPercent;
				swapped[to] = fromPercent;
				offer(swapped);
			}
			// 端数の移動（下限超過分に端数を持つメンバーから別のメンバーへ端数だけを移す）
			if (fromRemainder > 0 && toPercent + fromRemainder <= maxPercent) {
				const shifted = [...percents];
				shifted[from] = fromPercent - fromRemainder;
				shifted[to] = toPercent + fromRemainder;
				offer(shifted);
			}
		}
	}
	return neighbors;
}

/** メンバー数に対する合計 totalUnits の候補数（テストや目安表示用） */
export function countFullCandidates(
	memberCount: number,
	totalUnits: number = QUICK_SIM_OPTIMIZER_TOTAL_UNITS,
	maxUnits: number = QUICK_SIM_OPTIMIZER_MAX_UNITS,
): number {
	let counts: number[] = Array.from({ length: totalUnits + 1 }, () => 0);
	counts[0] = 1;
	for (let index = 0; index < memberCount; index++) {
		const next: number[] = Array.from({ length: totalUnits + 1 }, () => 0);
		for (let remaining = 0; remaining <= totalUnits; remaining++) {
			if (counts[remaining] === 0) {
				continue;
			}
			for (
				let units = 0;
				units <= maxUnits && remaining + units <= totalUnits;
				units++
			) {
				next[remaining + units] += counts[remaining];
			}
		}
		counts = next;
	}
	return counts[totalUnits];
}
