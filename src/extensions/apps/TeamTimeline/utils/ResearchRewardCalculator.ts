/**
 * ResearchRewardCalculator.ts
 * 睡眠リサーチによるゆめのかけら・リサーチEXPの期待値と、
 * カビゴンランクアップ報酬（ゆめのかけら）を計算するモジュール。
 *
 * - リサーチ報酬の基準テーブル（`researchRewardsTable.json`）は、
 *   オープンソースの寝顔・SPO・フィールドデータ（bennyhe/pokeSleepCalc）に基づき、
 *   全9フィールドの睡眠リサーチ抽選（SPO消費＋最終枠最低保証＋いいキャンプチケット追加枠）を
 *   事前計算したルックアップテーブルである。
 * - 実行時はねむけパワー相当のエナジーで二分探索＋線形補間を行い、O(log N) で高速に算出する。
 * - カビゴンランクアップ報酬は `src/data/field.json` のランク必要エナジー差分 ÷ 90 で算出する。
 */

import { getEventBonus } from "../../../../data/events";
import fields from "../../../../data/fields";
import type { PokemonBoxItem } from "../../../../util/Box/PokemonBox";
import Rank from "../../../../util/Rank";
import researchRewardsTableJson from "../data/researchRewardsTable.json";
import { FULL_SLEEP_MINUTES } from "../simulation/EnergyCalculator";
import type { CookingSimulationResult } from "../types/CookingTypes";
import {
	type DailyResearchReward,
	DEFAULT_RESEARCH_REWARD_SETTINGS,
	normalizeResearchRewardSettings,
	type ResearchRewardSettings,
	type ResearchRewardSummary,
} from "../types/ResearchRewardTypes";
import type { TimelineBonusSettings } from "../types/TimelineBonusSettingsTypes";
import type { TimeSlotResult } from "../types/TimeSlotTypes";
import type { ExpandedTimelineSlot } from "./TimelineDayExpansion";

/** サブスキル「ゆめのかけらボーナス」1匹あたりの増加率 (+6%) */
export const DREAM_SHARD_BONUS_RATE_PER_MEMBER = 0.06;

/** サブスキル「リサーチEXPボーナス」1匹あたりの増加率 (+9%) */
export const RESEARCH_EXP_BONUS_RATE_PER_MEMBER = 0.09;

/** カビゴンランクアップ報酬（ゆめのかけら）の必要エナジー差分に対する除数 */
export const RANK_UP_DREAM_SHARD_DIVISOR = 90;

/** 1日あたりの睡眠スコア上限 */
export const MAX_DAILY_SLEEP_SCORE = 100;

/** 睡眠スコアの既定値（タイムラインに睡眠区間がない場合） */
const DEFAULT_SLEEP_SCORE = 100;

/** 事前計算テーブルの1行: [effectiveEnergy, dreamShards, researchExp, gctDreamShards, gctResearchExp] */
type RewardTablePoint = readonly [number, number, number, number, number];

interface FieldRewardTableEntry {
	readonly fieldIndex: number;
	readonly mapId: string;
	readonly expert: boolean;
	readonly points: readonly RewardTablePoint[];
}

interface ResearchRewardsTableFile {
	readonly fields: readonly FieldRewardTableEntry[];
}

const RESEARCH_REWARDS_TABLE =
	researchRewardsTableJson as unknown as ResearchRewardsTableFile;

/** リサーチ報酬の基本期待値（ボーナス・倍率適用前） */
export interface BaseResearchReward {
	dreamShards: number;
	researchExp: number;
}

/** 睡眠チーム内のリサーチ系サブスキル保有数 */
export interface SleepResearchBonusCounts {
	dreamShardBonusCount: number;
	researchExpBonusCount: number;
}

/** 1日分のリサーチ計算入力（TimelineSimulator / HelpingSimulationSnapshot 共通） */
export interface DailyResearchInput {
	dayIndex: number;
	/** その日の終了時点で増えたEP（累積ではなく当日の増分） */
	dayTotalEP: number;
	/** その日の睡眠スコア（0〜100） */
	sleepScore: number;
	/** 就寝チーム内のゆめのかけらボーナス保有数 */
	dreamShardBonusCount: number;
	/** 就寝チーム内のリサーチEXPボーナス保有数 */
	researchExpBonusCount: number;
}

/** ホリデー系イベント名パターン（リサーチゆめのかけら2倍） */
const HOLIDAY_EVENT_NAME_PATTERN = /^holiday \d{4}$/;

/** イベントに紐づくゆめのかけら関連倍率 */
export interface EventDreamShardBonus {
	/** イベントによる睡眠リサーチゆめのかけら倍率 */
	researchDreamShardMultiplier: number;
	/** イベントによるメインスキル（ゆめのかけらゲットS等）倍率 */
	skillDreamShardMultiplier: number;
}

/**
 * 選択中イベントに紐づくゆめのかけら倍率（リサーチ・メインスキル）を解決する。
 *
 * - メインスキル倍率は `src/data/event.json` の `effects.dreamShard` を参照する
 *   （例: `holiday 2026` は 2倍、`dream shard week` 系は 1.5倍）。
 * - 睡眠リサーチのゆめのかけら倍率は `src/data/event.json` に項目が存在しないため、
 *   ホリデー系イベント（`holiday 2026` 等）に対して 2倍 を拡張側で自動適用する。
 */
export function resolveEventDreamShardBonus(
	bonusSettings?: Pick<
		TimelineBonusSettings,
		"event" | "customEventBonus"
	> | null,
): EventDreamShardBonus {
	if (!bonusSettings || bonusSettings.event === "none") {
		return {
			researchDreamShardMultiplier: 1,
			skillDreamShardMultiplier: 1,
		};
	}
	const eventEffects = getEventBonus(
		bonusSettings.event,
		bonusSettings.customEventBonus,
	);
	const researchDreamShardMultiplier = HOLIDAY_EVENT_NAME_PATTERN.test(
		bonusSettings.event,
	)
		? 2
		: 1;
	return {
		researchDreamShardMultiplier,
		skillDreamShardMultiplier: eventEffects.dreamShard,
	};
}

/**
 * フィールドインデックスを有効範囲（0 〜 fields.length - 1）へ正規化する。
 * 未選択（-1 等）の場合はワカクサ本島（0）にフォールバックする。
 */
export function normalizeResearchFieldIndex(fieldIndex: number): number {
	if (!Number.isFinite(fieldIndex) || fieldIndex < 0) {
		return 0;
	}
	return Math.min(Math.floor(fieldIndex), fields.length - 1);
}

/**
 * 事前計算テーブルから、指定フィールド・実効エナジー（ねむけパワー ÷ 100）に対する
 * 睡眠リサーチの基本期待値（ゆめのかけら・リサーチEXP）を線形補間で求める。
 */
export function lookupResearchBaseReward(
	fieldIndex: number,
	effectiveEnergy: number,
	isGoodCampTicketSet: boolean,
): BaseResearchReward {
	if (!Number.isFinite(effectiveEnergy) || effectiveEnergy <= 0) {
		const clampedField = normalizeResearchFieldIndex(fieldIndex);
		const table =
			RESEARCH_REWARDS_TABLE.fields[clampedField] ??
			RESEARCH_REWARDS_TABLE.fields[0];
		const first = table?.points[0];
		if (!first) {
			return { dreamShards: 0, researchExp: 0 };
		}
		return isGoodCampTicketSet
			? { dreamShards: first[3], researchExp: first[4] }
			: { dreamShards: first[1], researchExp: first[2] };
	}

	const clampedField = normalizeResearchFieldIndex(fieldIndex);
	const table =
		RESEARCH_REWARDS_TABLE.fields[clampedField] ??
		RESEARCH_REWARDS_TABLE.fields[0];
	const points = table?.points;
	if (!points || points.length === 0) {
		return { dreamShards: 0, researchExp: 0 };
	}

	const shardIdx = isGoodCampTicketSet ? 3 : 1;
	const expIdx = isGoodCampTicketSet ? 4 : 2;

	if (effectiveEnergy <= points[0][0]) {
		return {
			dreamShards: points[0][shardIdx],
			researchExp: points[0][expIdx],
		};
	}

	const last = points[points.length - 1];
	if (effectiveEnergy >= last[0]) {
		return {
			dreamShards: last[shardIdx],
			researchExp: last[expIdx],
		};
	}

	// 二分探索で points[lo][0] <= effectiveEnergy < points[hi][0] を求める
	let lo = 0;
	let hi = points.length - 1;
	while (lo + 1 < hi) {
		const mid = (lo + hi) >> 1;
		if (points[mid][0] <= effectiveEnergy) {
			lo = mid;
		} else {
			hi = mid;
		}
	}

	const p0 = points[lo];
	const p1 = points[hi];
	const span = p1[0] - p0[0];
	const ratio = span > 0 ? (effectiveEnergy - p0[0]) / span : 0;

	return {
		dreamShards: p0[shardIdx] + (p1[shardIdx] - p0[shardIdx]) * ratio,
		researchExp: p0[expIdx] + (p1[expIdx] - p0[expIdx]) * ratio,
	};
}

/**
 * 指定フィールドの rankIndex（0=ノーマル1 〜 34=マスター20）到達時の
 * カビゴンランクアップ報酬（ゆめのかけら）を返す。
 * ノーマル1（rankIndex <= 0）は 0。
 */
export function calculateRankUpDreamShardAtRank(
	fieldIndex: number,
	rankIndex: number,
): number {
	const clampedField = normalizeResearchFieldIndex(fieldIndex);
	const field = fields[clampedField];
	if (!field) {
		return 0;
	}
	// field.ranks には末尾に番兵（MAX_STRENGTH + 1）が入っているため最後の有効ランクは length - 2
	const maxValidRankIndex = field.ranks.length - 2;
	if (rankIndex <= 0 || rankIndex > maxValidRankIndex) {
		return 0;
	}
	const diff = field.ranks[rankIndex] - field.ranks[rankIndex - 1];
	if (diff <= 0) {
		return 0;
	}
	return Math.round(diff / RANK_UP_DREAM_SHARD_DIVISOR);
}

/**
 * 指定フィールドで totalEnergy に到達した際のカビゴンランクインデックス（0〜34）を返す。
 */
export function resolveSnorlaxRankIndex(
	fieldIndex: number,
	totalEnergy: number,
): number {
	const clampedField = normalizeResearchFieldIndex(fieldIndex);
	const field = fields[clampedField];
	if (!field) {
		return 0;
	}
	const safeEnergy = Number.isFinite(totalEnergy)
		? Math.max(0, totalEnergy)
		: 0;
	const rank = new Rank(safeEnergy, field.ranks);
	const maxValidRankIndex = field.ranks.length - 2;
	return Math.min(rank.index, maxValidRankIndex);
}

/**
 * 指定フィールドで 0 から totalEnergy に到達するまでに獲得する
 * カビゴンランクアップ報酬（ゆめのかけら）の累計を返す。
 */
export function calculateCumulativeRankUpDreamShards(
	fieldIndex: number,
	totalEnergy: number,
): number {
	const rankIndex = resolveSnorlaxRankIndex(fieldIndex, totalEnergy);
	let sum = 0;
	for (let r = 1; r <= rankIndex; r++) {
		sum += calculateRankUpDreamShardAtRank(fieldIndex, r);
	}
	return sum;
}

/**
 * prevEnergy から nextEnergy へ増加した際に獲得する
 * カビゴンランクアップ報酬（ゆめのかけら）の増分を返す。
 */
export function calculateIncrementalRankUpDreamShards(
	fieldIndex: number,
	prevEnergy: number,
	nextEnergy: number,
): number {
	if (nextEnergy <= prevEnergy) {
		return 0;
	}
	const prevRank = resolveSnorlaxRankIndex(fieldIndex, prevEnergy);
	const nextRank = resolveSnorlaxRankIndex(fieldIndex, nextEnergy);
	let sum = 0;
	for (let r = prevRank + 1; r <= nextRank; r++) {
		sum += calculateRankUpDreamShardAtRank(fieldIndex, r);
	}
	return sum;
}

/**
 * ポケモン1体が解放済みサブスキルに「ゆめのかけらボーナス」「リサーチEXPボーナス」を持つか判定する。
 */
export function getPokemonResearchBonusFlags(pokemon: PokemonBoxItem): {
	hasDreamShardBonus: boolean;
	hasResearchExpBonus: boolean;
} {
	const activeSubSkills = pokemon.iv.subSkills.getActiveSubSkills(
		pokemon.iv.level,
	);
	let hasDreamShardBonus = false;
	let hasResearchExpBonus = false;
	for (const subSkill of activeSubSkills) {
		if (subSkill.name === "Dream Shard Bonus") {
			hasDreamShardBonus = true;
		} else if (subSkill.name === "Research EXP Bonus") {
			hasResearchExpBonus = true;
		}
	}
	return { hasDreamShardBonus, hasResearchExpBonus };
}

/**
 * 就寝チーム内の「ゆめのかけらボーナス」「リサーチEXPボーナス」保有匹数を集計する。
 */
export function extractSleepResearchBonusCounts(
	teamAtSleep: readonly (PokemonBoxItem | null | undefined)[],
): SleepResearchBonusCounts {
	let dreamShardBonusCount = 0;
	let researchExpBonusCount = 0;
	const seenIds = new Set<number>();

	for (const member of teamAtSleep) {
		if (!member || seenIds.has(member.id)) {
			continue;
		}
		seenIds.add(member.id);
		const flags = getPokemonResearchBonusFlags(member);
		if (flags.hasDreamShardBonus) {
			dreamShardBonusCount++;
		}
		if (flags.hasResearchExpBonus) {
			researchExpBonusCount++;
		}
	}

	return { dreamShardBonusCount, researchExpBonusCount };
}

/**
 * 睡眠時間（分）から睡眠スコア（0〜100）を算出する。
 */
export function calculateSleepScoreFromMinutes(sleepMinutes: number): number {
	if (!Number.isFinite(sleepMinutes) || sleepMinutes <= 0) {
		return 0;
	}
	return Math.min(
		MAX_DAILY_SLEEP_SCORE,
		Math.round((sleepMinutes / FULL_SLEEP_MINUTES) * MAX_DAILY_SLEEP_SCORE),
	);
}

/**
 * 日別リサーチ入力の配列から、期間全体のリサーチ報酬・ランクアップ報酬・スキル由来かけらを
 * 合算した ResearchRewardSummary を算出する。
 */
export function calculateResearchRewardSummary(input: {
	fieldIndex: number;
	isGoodCampTicketSet: boolean;
	skillDreamShards: number;
	dailyInputs: readonly DailyResearchInput[];
	settings?: Partial<ResearchRewardSettings> | null;
	/** イベント由来の睡眠リサーチゆめのかけら倍率（未指定時は 1） */
	eventResearchDreamShardMultiplier?: number;
	/**
	 * 期間開始時点の累積カビゴンエナジー（EP）。
	 * ねむけパワーとランクアップ報酬はこの値を起点に累積する。
	 * 開始時点で既に到達しているランク分の報酬は含めない。
	 * 未指定時は 0（従来動作）。
	 */
	initialSnorlaxEP?: number;
}): ResearchRewardSummary {
	const settings = normalizeResearchRewardSettings(
		input.settings ?? DEFAULT_RESEARCH_REWARD_SETTINGS,
	);
	const eventResearchMultiplier =
		typeof input.eventResearchDreamShardMultiplier === "number" &&
		Number.isFinite(input.eventResearchDreamShardMultiplier) &&
		input.eventResearchDreamShardMultiplier > 0
			? input.eventResearchDreamShardMultiplier
			: 1;
	const effectiveResearchDreamShardMultiplier =
		settings.researchDreamShardMultiplier * eventResearchMultiplier;
	const fieldIndex = normalizeResearchFieldIndex(input.fieldIndex);
	const skillDreamShards = Math.max(0, input.skillDreamShards);

	let cumulativeEP =
		typeof input.initialSnorlaxEP === "number" &&
		Number.isFinite(input.initialSnorlaxEP) &&
		input.initialSnorlaxEP > 0
			? Math.floor(input.initialSnorlaxEP)
			: 0;
	let totalResearchDreamShards = 0;
	let totalRankUpDreamShards = 0;
	let totalResearchExp = 0;
	let totalConvertedExpDreamShards = 0;
	const dailyRewards: DailyResearchReward[] = [];

	for (const day of input.dailyInputs) {
		const prevEP = cumulativeEP;
		const nextEP = Math.max(prevEP, prevEP + Math.max(0, day.dayTotalEP));
		cumulativeEP = nextEP;

		const rankUpDreamShards = calculateIncrementalRankUpDreamShards(
			fieldIndex,
			prevEP,
			nextEP,
		);
		const sleepScore = Math.max(
			0,
			Math.min(MAX_DAILY_SLEEP_SCORE, day.sleepScore),
		);
		const drowsyPower = nextEP * sleepScore * settings.drowsyPowerMultiplier;
		const effectiveEnergy = drowsyPower / MAX_DAILY_SLEEP_SCORE;

		let researchDreamShards = 0;
		let researchExp = 0;
		if (sleepScore > 0) {
			const base = lookupResearchBaseReward(
				fieldIndex,
				effectiveEnergy,
				input.isGoodCampTicketSet,
			);
			const dsbMultiplier =
				1 +
				Math.max(0, day.dreamShardBonusCount) *
					DREAM_SHARD_BONUS_RATE_PER_MEMBER;
			const rebMultiplier =
				1 +
				Math.max(0, day.researchExpBonusCount) *
					RESEARCH_EXP_BONUS_RATE_PER_MEMBER;

			researchDreamShards = Math.round(
				base.dreamShards *
					dsbMultiplier *
					effectiveResearchDreamShardMultiplier,
			);
			researchExp = Math.round(
				base.researchExp * rebMultiplier * settings.researchExpMultiplier,
			);
		}

		const convertedExpDreamShards = settings.isResearchRankMax
			? researchExp
			: 0;

		totalResearchDreamShards += researchDreamShards;
		totalRankUpDreamShards += rankUpDreamShards;
		totalResearchExp += researchExp;
		totalConvertedExpDreamShards += convertedExpDreamShards;

		dailyRewards.push({
			dayIndex: day.dayIndex,
			sleepSnorlaxEP: nextEP,
			endOfDaySnorlaxEP: nextEP,
			sleepScore,
			drowsyPower,
			dreamShardBonusCount: day.dreamShardBonusCount,
			researchExpBonusCount: day.researchExpBonusCount,
			researchDreamShards,
			researchExp,
			convertedExpDreamShards,
			rankUpDreamShards,
		});
	}

	const finalRankIndex = resolveSnorlaxRankIndex(fieldIndex, cumulativeEP);
	const totalDreamShards =
		totalResearchDreamShards +
		totalRankUpDreamShards +
		skillDreamShards +
		totalConvertedExpDreamShards;

	return {
		researchDreamShards: totalResearchDreamShards,
		rankUpDreamShards: totalRankUpDreamShards,
		skillDreamShards,
		convertedExpDreamShards: totalConvertedExpDreamShards,
		totalDreamShards,
		totalResearchExp,
		finalSnorlaxEP: cumulativeEP,
		finalRankIndex,
		dailyRewards,
	};
}

/**
 * 展開済みタイムラインとスロット結果から、日別の睡眠スコア・就寝チームボーナス・
 * スロット別EP比率を用いて日別リサーチ入力を構築する。
 *
 * 料理シミュレーション ON 時は、非料理EP（きのみ＋スキル＋きのみゾーン）に
 * 各日の料理EP（`cookingResult.dailySummaries[dayIndex].totalCookingEP`）を加算する。
 * 料理シミュレーション OFF 時は、日別のきのみ＋食材＋スキル＋きのみゾーンEPを使う。
 */
export function buildDailyResearchInputsFromTimeline(input: {
	expandedSlots: readonly ExpandedTimelineSlot[];
	slotResults: ReadonlyMap<string, TimeSlotResult[]>;
	pokemonById: ReadonlyMap<number, PokemonBoxItem>;
	simulationDays: number;
	dayNonCookingEP: readonly number[];
	dayIngredientEP: readonly number[];
	cookingResult?: CookingSimulationResult;
	/**
	 * その夜に就寝した編成（日ごと）。渡された日は、スロット結果からの
	 * 推定よりこちらを優先する。一日の途中から計算する場合や最終日など、
	 * 翌朝の起床スロット結果から就寝編成を推定できない日でも、
	 * その夜の編成でボーナスを数えられる。
	 */
	sleepMembersByDay?: readonly (readonly PokemonBoxItem[] | null)[];
}): DailyResearchInput[] {
	const {
		expandedSlots,
		slotResults,
		pokemonById,
		simulationDays,
		dayNonCookingEP,
		dayIngredientEP,
		cookingResult,
		sleepMembersByDay: explicitSleepMembersByDay,
	} = input;

	const days = Math.max(1, simulationDays);
	const sleepMinutesByDay = Array.from({ length: days }, () => 0);
	const hasSleepSlotByDay = Array.from({ length: days }, () => false);
	const sleepMembersByDay: PokemonBoxItem[][] = Array.from(
		{ length: days },
		() => [],
	);
	const fallbackMembersByDay: PokemonBoxItem[][] = Array.from(
		{ length: days },
		() => [],
	);

	for (const expanded of expandedSlots) {
		const dayIndex = expanded.dayIndex;
		if (dayIndex < 0 || dayIndex >= days) {
			continue;
		}
		const results = slotResults.get(expanded.slot.id) ?? [];
		if (results.length === 0) {
			continue;
		}

		let slotIsSleeping = false;
		let slotSleepMinutes = 0;
		for (const result of results) {
			const pokemon = pokemonById.get(result.pokemonId);
			if (pokemon && fallbackMembersByDay[dayIndex].length < 5) {
				fallbackMembersByDay[dayIndex].push(pokemon);
			}
			if (result.isSleeping) {
				slotIsSleeping = true;
				slotSleepMinutes = Math.max(slotSleepMinutes, result.durationMinutes);
				if (pokemon) {
					sleepMembersByDay[dayIndex].push(pokemon);
				}
			}
		}

		if (slotIsSleeping) {
			hasSleepSlotByDay[dayIndex] = true;
			sleepMinutesByDay[dayIndex] += slotSleepMinutes;
		}
	}

	const dailyInputs: DailyResearchInput[] = [];
	for (let dayIndex = 0; dayIndex < days; dayIndex++) {
		const nonCookingEP = dayNonCookingEP[dayIndex] ?? 0;
		const foodEP = cookingResult
			? (cookingResult.dailySummaries[dayIndex]?.totalCookingEP ?? 0)
			: (dayIngredientEP[dayIndex] ?? 0);
		const dayTotalEP = nonCookingEP + foodEP;

		const sleepScore = hasSleepSlotByDay[dayIndex]
			? calculateSleepScoreFromMinutes(sleepMinutesByDay[dayIndex])
			: DEFAULT_SLEEP_SCORE;

		const explicitMembers = explicitSleepMembersByDay?.[dayIndex];
		const membersAtSleep =
			explicitMembers && explicitMembers.length > 0
				? explicitMembers
				: sleepMembersByDay[dayIndex].length > 0
					? sleepMembersByDay[dayIndex]
					: fallbackMembersByDay[dayIndex];
		const { dreamShardBonusCount, researchExpBonusCount } =
			extractSleepResearchBonusCounts(membersAtSleep);

		dailyInputs.push({
			dayIndex,
			dayTotalEP,
			sleepScore,
			dreamShardBonusCount,
			researchExpBonusCount,
		});
	}

	return dailyInputs;
}
