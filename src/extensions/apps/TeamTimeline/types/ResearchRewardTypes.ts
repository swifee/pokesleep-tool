/**
 * ResearchRewardTypes.ts
 * 睡眠リサーチによるゆめのかけら・リサーチEXPおよび
 * カビゴンランクアップ報酬のシミュレーション設定・結果型定義。
 */

/**
 * リサーチ報酬シミュレーションの追加設定。
 * SimulationConfig にオプショナルで埋め込み、未指定時は既定値にフォールバックする。
 */
export interface ResearchRewardSettings {
	/** リサーチランク上限（カンスト）: ON のときリサーチEXPを 1:1 でゆめのかけらへ変換する */
	isResearchRankMax: boolean;
	/** 睡眠リサーチのゆめのかけら倍率（こううんのおこう等の追加倍率） */
	researchDreamShardMultiplier: number;
	/** メインスキル（ゆめのかけらゲットS等）のゆめのかけら追加倍率 */
	skillDreamShardMultiplier: number;
	/** 睡眠リサーチのリサーチEXP倍率（イベント・しゅうちゅうのおこう等） */
	researchExpMultiplier: number;
	/** ねむけパワー倍率（グッドスリープデー等） */
	drowsyPowerMultiplier: number;
}

/** 既定のリサーチ報酬設定 */
export const DEFAULT_RESEARCH_REWARD_SETTINGS: ResearchRewardSettings = {
	isResearchRankMax: false,
	researchDreamShardMultiplier: 1,
	skillDreamShardMultiplier: 1,
	researchExpMultiplier: 1,
	drowsyPowerMultiplier: 1,
};

/** 設定 UI で選択可能なリサーチゆめのかけら／EXP倍率の候補 */
export const RESEARCH_REWARD_MULTIPLIER_OPTIONS: readonly number[] = [
	1, 1.5, 2, 3, 4,
];

/** 設定 UI で選択可能なスキルゆめのかけら追加倍率の候補 */
export const SKILL_DREAM_SHARD_MULTIPLIER_OPTIONS: readonly number[] = [
	1, 1.5, 2,
];

/** 設定 UI で選択可能なねむけパワー倍率の候補 */
export const DROWSY_POWER_MULTIPLIER_OPTIONS: readonly number[] = [
	1, 1.5, 2, 2.5, 3, 4,
];

/**
 * 1日あたりのリサーチ報酬およびランクアップ報酬の内訳。
 */
export interface DailyResearchReward {
	/** 対象日インデックス（0始まり） */
	dayIndex: number;
	/** その日の睡眠リサーチ時点での累積カビゴンエナジー */
	sleepSnorlaxEP: number;
	/** その日の終了時点での累積カビゴンエナジー */
	endOfDaySnorlaxEP: number;
	/** その日の睡眠スコア合計（0〜100） */
	sleepScore: number;
	/** その日のねむけパワー合計 */
	drowsyPower: number;
	/** 就寝チーム内のゆめのかけらボーナス保有数（最大5） */
	dreamShardBonusCount: number;
	/** 就寝チーム内のリサーチEXPボーナス保有数（最大5） */
	researchExpBonusCount: number;
	/** 睡眠リサーチで獲得したゆめのかけら（ボーナス・倍率適用後） */
	researchDreamShards: number;
	/** 睡眠リサーチで獲得したリサーチEXP（ボーナス・倍率適用後） */
	researchExp: number;
	/** カンストON時にリサーチEXPからゆめのかけらへ変換された量 */
	convertedExpDreamShards: number;
	/** その日のエナジー増加によって獲得したカビゴンランクアップ報酬ゆめのかけら */
	rankUpDreamShards: number;
}

/**
 * 期間全体のリサーチ報酬・ゆめのかけら・リサーチEXPの集計結果。
 */
export interface ResearchRewardSummary {
	/** 睡眠リサーチ由来のゆめのかけら合計（ボーナス・倍率適用後） */
	researchDreamShards: number;
	/** カビゴンランクアップ報酬のゆめのかけら合計 */
	rankUpDreamShards: number;
	/** メインスキル（ゆめのかけらゲットS等）由来のゆめのかけら合計 */
	skillDreamShards: number;
	/** リサーチランク上限（カンスト）時にリサーチEXPから変換されたゆめのかけら合計 */
	convertedExpDreamShards: number;
	/** 期間総合計ゆめのかけら（リサーチ + ランクアップ + スキル + カンスト変換） */
	totalDreamShards: number;
	/** 期間総合計リサーチEXP（ボーナス・倍率適用後） */
	totalResearchExp: number;
	/** 期間終了時の累積カビゴンエナジー */
	finalSnorlaxEP: number;
	/** 期間終了時のカビゴンランクインデックス（0=ノーマル1〜34=マスター20） */
	finalRankIndex: number;
	/** 日別の内訳 */
	dailyRewards: DailyResearchReward[];
}

/**
 * 不正・欠落値を安全な範囲に丸めて ResearchRewardSettings を正規化する。
 */
export function normalizeResearchRewardSettings(
	settings?: Partial<ResearchRewardSettings> | null,
): ResearchRewardSettings {
	const clampMultiplier = (value: unknown, fallback: number): number => {
		if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
			return fallback;
		}
		return Math.min(10, Math.max(0.1, value));
	};
	return {
		isResearchRankMax: Boolean(settings?.isResearchRankMax),
		researchDreamShardMultiplier: clampMultiplier(
			settings?.researchDreamShardMultiplier,
			DEFAULT_RESEARCH_REWARD_SETTINGS.researchDreamShardMultiplier,
		),
		skillDreamShardMultiplier: clampMultiplier(
			settings?.skillDreamShardMultiplier,
			DEFAULT_RESEARCH_REWARD_SETTINGS.skillDreamShardMultiplier,
		),
		researchExpMultiplier: clampMultiplier(
			settings?.researchExpMultiplier,
			DEFAULT_RESEARCH_REWARD_SETTINGS.researchExpMultiplier,
		),
		drowsyPowerMultiplier: clampMultiplier(
			settings?.drowsyPowerMultiplier,
			DEFAULT_RESEARCH_REWARD_SETTINGS.drowsyPowerMultiplier,
		),
	};
}
