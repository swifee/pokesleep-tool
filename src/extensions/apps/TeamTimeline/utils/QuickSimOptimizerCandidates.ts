/**
 * QuickSimOptimizerCandidates.ts
 * 起用率最適化の候補（メンバー順の単位数・起用率%）を扱う純粋関数。
 *
 * - 単位数 1 = 刻み（20%）。自由メンバーには 20% 刻みで合計 500% になるよう配分する。
 * - 一部メンバーの起用率が固定されている場合、残りの起用率を自由メンバーへ配分する。
 *   残り起用率が 20% の倍数でないときは、自由メンバーのうち 1 匹に端数（1〜19%）を
 *   割り当てて合計をちょうど 500% に保つ。
 * - 単体 EP 表（メンバーごと・単位数ごとの単独 EP）の和を代理スコアとして、
 *   残余最大スコアの上界（suffixBest）を使った最良優先探索（A*）で上位 K 件を厳密に取り出す。
 *   16 体でも実用的な時間で終わるよう、排他グループ所属メンバーを先頭に、その他をスコア降順に
 *   並べて探索する。
 * - 局所探索の近傍は「自由メンバー間の 1 刻み移動」「2 匹の起用率入れ替え」
 *   「端数持ちメンバーからの端数移動」。
 * - 同時に編成できないメンバーの組（とくべつなポケモン）は、組の合計起用率が
 *   1 匹分（100%）を超える候補を生成しない。
 */

import {
	isQuickSimOptimizerMemberCountSupported,
	QUICK_SIM_OPTIMIZER_MAX_MEMBERS,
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
	| "noRemainingUsage"
	| "insufficientFreeCapacity"
	| "trivialAllocation";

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
 * 起用率の最適化を実行できる条件（メンバー数・固定起用率の整合性・探索余地）を検証する。
 * 問題なければ null を返す。
 */
export function validateQuickSimOptimizerUsageConstraints(
	members: readonly QuickSimOptimizerMember[],
	exclusiveGroups: QuickSimOptimizerExclusiveGroups = [],
): QuickSimOptimizerUsageConstraintError | null {
	const memberCount = members.length;
	if (memberCount > QUICK_SIM_OPTIMIZER_MAX_MEMBERS) {
		return "memberCount";
	}
	const fixedPercents = members.map((member) =>
		member.fixedUsagePercent === undefined
			? null
			: clampQuickSimUsagePercent(member.fixedUsagePercent),
	);
	let lockedCount = 0;
	let fixedTotal = 0;
	for (const fixed of fixedPercents) {
		if (fixed !== null) {
			lockedCount += 1;
			fixedTotal += fixed;
		}
	}
	if (lockedCount === 0) {
		return isQuickSimOptimizerMemberCountSupported(memberCount)
			? null
			: "memberCount";
	}
	if (fixedTotal > QUICK_SIM_TOTAL_USAGE_LIMIT_PERCENT) {
		return "fixedUsageExceeded";
	}
	for (const group of exclusiveGroups) {
		let groupFixed = 0;
		for (const memberIndex of group) {
			groupFixed += fixedPercents[memberIndex] ?? 0;
		}
		if (groupFixed > QUICK_SIM_MAX_USAGE_PERCENT) {
			return "fixedExclusiveExceeded";
		}
	}
	const freeCount = memberCount - lockedCount;
	const remainingPercent = QUICK_SIM_TOTAL_USAGE_LIMIT_PERCENT - fixedTotal;
	if (remainingPercent <= 0 || freeCount === 0) {
		return "noRemainingUsage";
	}
	const maxFreeCapacity = freeCount * QUICK_SIM_MAX_USAGE_PERCENT;
	if (maxFreeCapacity < remainingPercent) {
		return "insufficientFreeCapacity";
	}
	if (maxFreeCapacity === remainingPercent) {
		return "trivialAllocation";
	}
	return null;
}

/** 単体 EP 表の線形補間（刻みの途中の起用率に対する代理スコア） */
function interpolatedSoloScore(
	soloRow: readonly number[],
	units: number,
	remainderPercent: number,
	stepPercent: number,
): number {
	const base = soloRow[units] ?? 0;
	if (remainderPercent <= 0 || stepPercent <= 0) {
		return base;
	}
	const next = soloRow[units + 1] ?? base;
	return base + ((next - base) * remainderPercent) / stepPercent;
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
		const percent = percents[index] ?? 0;
		const units = Math.floor(percent / stepPercent);
		const remainder = percent - units * stepPercent;
		score += interpolatedSoloScore(
			soloTable[index] ?? [],
			units,
			remainder,
			stepPercent,
		);
	}
	return score;
}

interface SearchNode {
	pos: number;
	remainingUnits: number;
	needRemainder: number;
	score: number;
	bound: number;
	assignedPercent: number;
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
 * 自由メンバー pos 以降で残り remainingUnits 単位（と端数 needRemainder）を
 * 使い切るときの代理スコアの最大値。到達できない状態は -Infinity。
 */
function buildFreeSuffixBest(
	orderedSoloRows: readonly (readonly number[])[],
	baseUnits: number,
	maxUnits: number,
	remainderPercent: number,
	stepPercent: number,
	maxPercent: number,
): number[][][] {
	const freeCount = orderedSoloRows.length;
	const remStates = remainderPercent > 0 ? 2 : 1;
	const suffixBest: number[][][] = Array.from({ length: freeCount + 1 }, () =>
		Array.from({ length: baseUnits + 1 }, () =>
			Array.from({ length: remStates }, () => Number.NEGATIVE_INFINITY),
		),
	);
	suffixBest[freeCount][0][0] = 0;
	const maxRemainderUnits = Math.min(
		maxUnits,
		Math.floor((maxPercent - remainderPercent) / stepPercent),
	);
	for (let pos = freeCount - 1; pos >= 0; pos--) {
		const soloRow = orderedSoloRows[pos];
		for (let remaining = 0; remaining <= baseUnits; remaining++) {
			const unitLimit = Math.min(maxUnits, remaining);
			let bestNoRem = Number.NEGATIVE_INFINITY;
			for (let units = 0; units <= unitLimit; units++) {
				const rest = suffixBest[pos + 1][remaining - units][0];
				if (rest === Number.NEGATIVE_INFINITY) {
					continue;
				}
				const value = rest + (soloRow[units] ?? 0);
				if (value > bestNoRem) {
					bestNoRem = value;
				}
			}
			suffixBest[pos][remaining][0] = bestNoRem;

			if (remStates === 2) {
				let bestWithRem = Number.NEGATIVE_INFINITY;
				// このメンバーに端数を渡さない
				for (let units = 0; units <= unitLimit; units++) {
					const rest = suffixBest[pos + 1][remaining - units][1];
					if (rest === Number.NEGATIVE_INFINITY) {
						continue;
					}
					const value = rest + (soloRow[units] ?? 0);
					if (value > bestWithRem) {
						bestWithRem = value;
					}
				}
				// このメンバーに端数を渡す
				const remUnitLimit = Math.min(maxRemainderUnits, remaining);
				for (let units = 0; units <= remUnitLimit; units++) {
					const rest = suffixBest[pos + 1][remaining - units][0];
					if (rest === Number.NEGATIVE_INFINITY) {
						continue;
					}
					const value =
						rest +
						interpolatedSoloScore(
							soloRow,
							units,
							remainderPercent,
							stepPercent,
						);
					if (value > bestWithRem) {
						bestWithRem = value;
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
 * - fixedPercents[i] が数値のメンバーはその起用率に固定する。
 * - 残りの起用率を自由メンバーへ stepPercent 刻みで配分する。
 * - 残り起用率に stepPercent 未満の端数があるときは、自由メンバーのうち 1 匹に
 *   その端数を加算して合計を totalPercent にぴったり合わせる。
 * - 同時に編成できない組（exclusiveGroups）の合計が maxPercent を超える候補は生成しない。
 */
export function selectTopPercentCandidatesBySurrogate(
	soloTable: QuickSimSoloTable,
	limit: number,
	fixedPercents: readonly (number | null)[],
	totalPercent: number = QUICK_SIM_TOTAL_USAGE_LIMIT_PERCENT,
	stepPercent: number = QUICK_SIM_OPTIMIZER_STEP_PERCENT,
	maxPercent: number = QUICK_SIM_MAX_USAGE_PERCENT,
	exclusiveGroups: QuickSimOptimizerExclusiveGroups = [],
): number[][] {
	const memberCount = soloTable.length;
	if (
		memberCount === 0 ||
		limit <= 0 ||
		fixedPercents.length !== memberCount ||
		stepPercent <= 0
	) {
		return [];
	}

	const basePercents: number[] = Array.from({ length: memberCount }, () => 0);
	const freeMemberIndexes: number[] = [];
	let fixedTotal = 0;
	for (let index = 0; index < memberCount; index++) {
		const fixed = fixedPercents[index];
		if (fixed !== null) {
			if (fixed < 0 || fixed > maxPercent) {
				return [];
			}
			basePercents[index] = fixed;
			fixedTotal += fixed;
		} else {
			freeMemberIndexes.push(index);
		}
	}

	const remainingPercent = totalPercent - fixedTotal;
	if (remainingPercent < 0) {
		return [];
	}

	// 排他グループごとに固定メンバーの使用分を除いた残余上限を求める
	const groupCaps: number[] = [];
	for (const group of exclusiveGroups) {
		let fixedInGroup = 0;
		for (const memberIndex of group) {
			const fixed = fixedPercents[memberIndex];
			if (fixed !== null) {
				fixedInGroup += fixed;
			}
		}
		if (fixedInGroup > maxPercent) {
			return [];
		}
		groupCaps.push(maxPercent - fixedInGroup);
	}

	if (freeMemberIndexes.length === 0) {
		return remainingPercent === 0 ? [basePercents] : [];
	}

	const maxUnits = Math.floor(maxPercent / stepPercent);
	const baseUnits = Math.floor(remainingPercent / stepPercent);
	const remainderPercent = remainingPercent - baseUnits * stepPercent;
	const hasRemainder = remainderPercent > 0;
	const maxRemainderUnits = Math.min(
		maxUnits,
		Math.floor((maxPercent - remainderPercent) / stepPercent),
	);

	// 排他グループに属する自由メンバーを先頭に、その他は単体最大スコア降順に並べる
	const groupCountByMember = new Map<number, number>();
	exclusiveGroups.forEach((group) => {
		for (const memberIndex of group) {
			groupCountByMember.set(
				memberIndex,
				(groupCountByMember.get(memberIndex) ?? 0) + 1,
			);
		}
	});
	const orderedFreeIndexes = [...freeMemberIndexes].sort((left, right) => {
		const leftGroups = groupCountByMember.get(left) ?? 0;
		const rightGroups = groupCountByMember.get(right) ?? 0;
		if (leftGroups !== rightGroups) {
			return rightGroups - leftGroups;
		}
		const leftPeak = soloTable[left]?.[maxUnits] ?? 0;
		const rightPeak = soloTable[right]?.[maxUnits] ?? 0;
		return rightPeak - leftPeak;
	});

	const freeCount = orderedFreeIndexes.length;
	const orderedSoloRows = orderedFreeIndexes.map(
		(memberIndex) => soloTable[memberIndex] ?? [],
	);
	const suffixBest = buildFreeSuffixBest(
		orderedSoloRows,
		baseUnits,
		maxUnits,
		remainderPercent,
		stepPercent,
		maxPercent,
	);
	const initialNeedRem = hasRemainder ? 1 : 0;
	const initialBound = suffixBest[0][baseUnits][initialNeedRem];
	if (initialBound === Number.NEGATIVE_INFINITY) {
		return [];
	}

	// 自由メンバー（並び替え後 pos）が所属する排他グループの index
	const memberToFreePos = new Map<number, number>();
	orderedFreeIndexes.forEach((memberIndex, pos) => {
		memberToFreePos.set(memberIndex, pos);
	});
	const groupIndexesByPos: number[][] = Array.from(
		{ length: freeCount },
		() => [],
	);
	exclusiveGroups.forEach((group, groupIndex) => {
		for (const memberIndex of group) {
			const pos = memberToFreePos.get(memberIndex);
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
		assignedPercent: 0,
		parent: null,
		groupUsed: hasActiveGroups
			? Array.from({ length: activeGroupCount }, () => 0)
			: null,
	});

	const reconstruct = (goal: SearchNode): number[] => {
		const percents = [...basePercents];
		let cursor: SearchNode | null = goal;
		while (cursor !== null && cursor.pos > 0) {
			percents[orderedFreeIndexes[cursor.pos - 1]] = cursor.assignedPercent;
			cursor = cursor.parent;
		}
		return percents;
	};

	const tryPushChild = (
		node: SearchNode,
		units: number,
		takeRemainder: boolean,
	): void => {
		const pos = node.pos;
		const nextRemUnits = node.remainingUnits - units;
		const nextNeedRem = takeRemainder ? 0 : node.needRemainder;
		const restBound = suffixBest[pos + 1][nextRemUnits][nextNeedRem];
		if (restBound === Number.NEGATIVE_INFINITY) {
			return;
		}
		const percent = takeRemainder
			? units * stepPercent + remainderPercent
			: units * stepPercent;
		let nextGroupUsed = node.groupUsed;
		const posGroups = groupIndexesByPos[pos];
		if (posGroups.length > 0 && node.groupUsed !== null) {
			for (const groupIndex of posGroups) {
				if (node.groupUsed[groupIndex] + percent > groupCaps[groupIndex]) {
					return;
				}
			}
			if (percent > 0) {
				nextGroupUsed = [...node.groupUsed];
				for (const groupIndex of posGroups) {
					nextGroupUsed[groupIndex] += percent;
				}
			}
		}
		const addedScore = takeRemainder
			? interpolatedSoloScore(
					orderedSoloRows[pos],
					units,
					remainderPercent,
					stepPercent,
				)
			: (orderedSoloRows[pos][units] ?? 0);
		const nextScore = node.score + addedScore;
		heap.push({
			pos: pos + 1,
			remainingUnits: nextRemUnits,
			needRemainder: nextNeedRem,
			score: nextScore,
			bound: nextScore + restBound,
			assignedPercent: percent,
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
		if (node.pos === freeCount) {
			results.push(reconstruct(node));
			continue;
		}
		if (node.pos === freeCount - 1) {
			// 最後の自由メンバーは残り単位数と端数が一意に決まる
			const units = node.remainingUnits;
			const takeRem = node.needRemainder === 1;
			const unitCap = takeRem ? maxRemainderUnits : maxUnits;
			if (units <= unitCap) {
				tryPushChild(node, units, takeRem);
			}
			continue;
		}
		const unitLimit = Math.min(maxUnits, node.remainingUnits);
		for (let units = unitLimit; units >= 0; units--) {
			tryPushChild(node, units, false);
		}
		if (node.needRemainder === 1) {
			const remUnitLimit = Math.min(maxRemainderUnits, node.remainingUnits);
			for (let units = remUnitLimit; units >= 0; units--) {
				tryPushChild(node, units, true);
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
		Array.from({ length: soloTable.length }, () => null),
		totalUnits,
		1,
		maxUnits,
		exclusiveGroups,
	);
}

/**
 * 局所探索の近傍（単位数配列向け、固定メンバーなし）。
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
		Array.from({ length: units.length }, () => null),
		1,
		maxUnits,
		exclusiveGroups,
	);
}

/**
 * 局所探索の近傍（起用率% 配列向け、固定メンバー対応）。
 * 固定メンバー（fixedPercents[i] !== null）は動かさず、自由メンバーだけで近傍を作る:
 * - 自由メンバー i から j へ stepPercent（20%）を移す
 * - 自由メンバー i と j の起用率を入れ替える
 * - 端数（stepPercent 未満の余り）を持つ自由メンバーがいる場合、その端数を別の自由メンバーへ移す
 * 同時に編成できない組（exclusiveGroups）の合計が maxPercent を超える近傍は除く。
 */
export function generateNeighborPercents(
	percents: QuickSimOptimizerPercents,
	fixedPercents: readonly (number | null)[],
	stepPercent: number = QUICK_SIM_OPTIMIZER_STEP_PERCENT,
	maxPercent: number = QUICK_SIM_MAX_USAGE_PERCENT,
	exclusiveGroups: QuickSimOptimizerExclusiveGroups = [],
): number[][] {
	const freeIndexes: number[] = [];
	for (let index = 0; index < percents.length; index++) {
		if ((fixedPercents[index] ?? null) === null) {
			freeIndexes.push(index);
		}
	}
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

	for (let leftPos = 0; leftPos < freeIndexes.length; leftPos++) {
		const from = freeIndexes[leftPos];
		const fromPercent = percents[from];
		const fromRemainder = fromPercent % stepPercent;
		for (let rightPos = 0; rightPos < freeIndexes.length; rightPos++) {
			if (leftPos === rightPos) {
				continue;
			}
			const to = freeIndexes[rightPos];
			const toPercent = percents[to];
			// 1 刻み移動
			if (fromPercent >= stepPercent && toPercent + stepPercent <= maxPercent) {
				const moved = [...percents];
				moved[from] = fromPercent - stepPercent;
				moved[to] = toPercent + stepPercent;
				offer(moved);
			}
			// 2 匹の起用率入れ替え
			if (leftPos < rightPos && fromPercent !== toPercent) {
				const swapped = [...percents];
				swapped[from] = toPercent;
				swapped[to] = fromPercent;
				offer(swapped);
			}
			// 端数の移動（端数持ちメンバーから別の自由メンバーへ端数だけを移す）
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
