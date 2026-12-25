import { describe, expect, it } from "vitest";
import { emptyBonusEffects } from "../../../../data/events";
import fields from "../../../../data/fields";
import { PokemonBoxItem } from "../../../../util/Box/PokemonBox";
import PokemonIv from "../../../../util/PokemonIv";
import SubSkill from "../../../../util/SubSkill";
import SubSkillList from "../../../../util/SubSkillList";
import {
	calculateCumulativeRankUpDreamShards,
	calculateIncrementalRankUpDreamShards,
	calculateRankUpDreamShardAtRank,
	calculateResearchRewardSummary,
	calculateSleepScoreFromMinutes,
	extractSleepResearchBonusCounts,
	lookupResearchBaseReward,
	normalizeResearchFieldIndex,
	resolveEventDreamShardBonus,
	resolveSnorlaxRankIndex,
} from "./ResearchRewardCalculator";

function createTestPokemon(
	id: number,
	level: number,
	subSkills: { lv10?: SubSkill; lv25?: SubSkill; lv50?: SubSkill } = {},
): PokemonBoxItem {
	const iv = new PokemonIv({
		pokemonName: "Pikachu",
		level,
		subSkills: new SubSkillList({
			lv10: subSkills.lv10 ?? null,
			lv25: subSkills.lv25 ?? null,
			lv50: subSkills.lv50 ?? null,
		}),
	});
	return new PokemonBoxItem(iv, `Test-${id}`, "", id);
}

describe("ResearchRewardCalculator", () => {
	describe("normalizeResearchFieldIndex", () => {
		it("負の値や不正値はワカクサ本島(0)にフォールバックし、上限を超える値は末尾フィールドに丸める", () => {
			expect(normalizeResearchFieldIndex(-1)).toBe(0);
			expect(normalizeResearchFieldIndex(Number.NaN)).toBe(0);
			expect(normalizeResearchFieldIndex(0)).toBe(0);
			expect(normalizeResearchFieldIndex(999)).toBe(fields.length - 1);
		});
	});

	describe("カビゴンランクアップ報酬", () => {
		it("ワカクサ本島・アンバー渓谷・ワカクサ本島EXの主要ランク報酬が実測値と一致する", () => {
			// ワカクサ本島 (index 0): Basic 2 = 35, Basic 3 = 45, Master 20 (index 34) = 7128
			expect(calculateRankUpDreamShardAtRank(0, 0)).toBe(0);
			expect(calculateRankUpDreamShardAtRank(0, 1)).toBe(35);
			expect(calculateRankUpDreamShardAtRank(0, 2)).toBe(45);
			expect(calculateRankUpDreamShardAtRank(0, 34)).toBe(7128);

			// アンバー渓谷 (index 6): Master 1 (index 15) = 1655, Master 5 (index 19) = 2073
			expect(calculateRankUpDreamShardAtRank(6, 15)).toBe(1655);
			expect(calculateRankUpDreamShardAtRank(6, 19)).toBe(2073);

			// ワカクサ本島 EX (index 7): Master 20 (index 34) = 13652
			expect(calculateRankUpDreamShardAtRank(7, 34)).toBe(13652);
		});

		it("累計報酬と日別増分の合計が一致する", () => {
			const step1 = calculateIncrementalRankUpDreamShards(0, 0, 100_000);
			const step2 = calculateIncrementalRankUpDreamShards(0, 100_000, 500_000);
			const step3 = calculateIncrementalRankUpDreamShards(
				0,
				500_000,
				2_000_000,
			);
			const cumulative = calculateCumulativeRankUpDreamShards(0, 2_000_000);

			expect(step1 + step2 + step3).toBe(cumulative);
			// ワカクサ200万はマスター17 (1,795,052) 到達で累計約 19,944
			expect(cumulative).toBeGreaterThan(19_000);
		});

		it("エナジーが減少または同値なら増分報酬は0", () => {
			expect(calculateIncrementalRankUpDreamShards(0, 500_000, 500_000)).toBe(
				0,
			);
			expect(calculateIncrementalRankUpDreamShards(0, 500_000, 100_000)).toBe(
				0,
			);
		});

		it("マスター20を超える非常に高いエナジーでもランクインデックスは34で頭打ちになる", () => {
			expect(resolveSnorlaxRankIndex(0, 99_999_999)).toBe(34);
		});
	});

	describe("lookupResearchBaseReward", () => {
		it("全9フィールドでエナジー増加に伴いリサーチ報酬が増加し、線形補間が機能する", () => {
			for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex++) {
				const low = lookupResearchBaseReward(fieldIndex, 100_000, false);
				const mid = lookupResearchBaseReward(fieldIndex, 1_000_000, false);
				const high = lookupResearchBaseReward(fieldIndex, 3_000_000, false);

				expect(low.dreamShards).toBeGreaterThan(0);
				expect(low.researchExp).toBeGreaterThan(0);
				expect(mid.dreamShards).toBeGreaterThan(low.dreamShards);
				expect(high.dreamShards).toBeGreaterThan(mid.dreamShards);
				expect(high.researchExp).toBeGreaterThan(mid.researchExp);
			}
		});

		it("いいキャンプチケットON時はOFF時より期待報酬が高くなる", () => {
			const off = lookupResearchBaseReward(5, 1_500_000, false);
			const on = lookupResearchBaseReward(5, 1_500_000, true);
			expect(on.dreamShards).toBeGreaterThan(off.dreamShards);
			expect(on.researchExp).toBeGreaterThan(off.researchExp);
		});

		it("高エナジー帯ではワカクサ本島よりゴールド旧発電所・EX島の方が頭打ちせず高い報酬になる", () => {
			const gg = lookupResearchBaseReward(0, 5_000_000, false);
			const ogpp = lookupResearchBaseReward(5, 5_000_000, false);
			const ggex = lookupResearchBaseReward(7, 5_000_000, false);

			expect(ogpp.dreamShards).toBeGreaterThan(gg.dreamShards);
			expect(ggex.dreamShards).toBeGreaterThan(ogpp.dreamShards);
		});
	});

	describe("extractSleepResearchBonusCounts", () => {
		it("解放済みレベルに達しているサブスキルのみカウントし、重複IDは二重カウントしない", () => {
			const p1 = createTestPokemon(1, 50, {
				lv10: new SubSkill("Dream Shard Bonus"),
				lv25: new SubSkill("Research EXP Bonus"),
			});
			// Lv.20 なので lv25 のサブスキルは未解放
			const p2 = createTestPokemon(2, 20, {
				lv10: new SubSkill("Dream Shard Bonus"),
				lv25: new SubSkill("Research EXP Bonus"),
			});

			const counts = extractSleepResearchBonusCounts([p1, p2, p1, null]);
			expect(counts.dreamShardBonusCount).toBe(2);
			expect(counts.researchExpBonusCount).toBe(1);
		});
	});

	describe("calculateSleepScoreFromMinutes", () => {
		it("510分で100点、480分で94点、0分以下で0点になる", () => {
			expect(calculateSleepScoreFromMinutes(510)).toBe(100);
			expect(calculateSleepScoreFromMinutes(600)).toBe(100);
			expect(calculateSleepScoreFromMinutes(480)).toBe(94);
			expect(calculateSleepScoreFromMinutes(0)).toBe(0);
			expect(calculateSleepScoreFromMinutes(-10)).toBe(0);
		});
	});

	describe("calculateResearchRewardSummary", () => {
		it("7日間の累積エナジー・サブスキルボーナス・イベント倍率・カンスト変換を正しく集計する", () => {
			const dailyInputs = Array.from({ length: 7 }, (_, dayIndex) => ({
				dayIndex,
				dayTotalEP: 300_000,
				sleepScore: 100,
				dreamShardBonusCount: 2, // +12%
				researchExpBonusCount: 1, // +9%
			}));

			const normalSummary = calculateResearchRewardSummary({
				fieldIndex: 0,
				isGoodCampTicketSet: false,
				skillDreamShards: 10_000,
				dailyInputs,
				settings: {
					isResearchRankMax: false,
					researchDreamShardMultiplier: 1,
					researchExpMultiplier: 1,
					drowsyPowerMultiplier: 1,
				},
			});

			expect(normalSummary.finalSnorlaxEP).toBe(2_100_000);
			expect(normalSummary.skillDreamShards).toBe(10_000);
			expect(normalSummary.convertedExpDreamShards).toBe(0);
			expect(normalSummary.rankUpDreamShards).toBe(
				calculateCumulativeRankUpDreamShards(0, 2_100_000),
			);
			expect(normalSummary.totalDreamShards).toBe(
				normalSummary.researchDreamShards +
					normalSummary.rankUpDreamShards +
					normalSummary.skillDreamShards,
			);
			// 日が進むにつれ累積エナジーが増え、リサーチ報酬も増加する
			expect(normalSummary.dailyRewards[6].researchDreamShards).toBeGreaterThan(
				normalSummary.dailyRewards[0].researchDreamShards,
			);

			// カンストON + 2倍イベント
			const boostedMaxSummary = calculateResearchRewardSummary({
				fieldIndex: 0,
				isGoodCampTicketSet: false,
				skillDreamShards: 10_000,
				dailyInputs,
				settings: {
					isResearchRankMax: true,
					researchDreamShardMultiplier: 2,
					researchExpMultiplier: 2,
					drowsyPowerMultiplier: 1,
				},
			});

			expect(boostedMaxSummary.convertedExpDreamShards).toBe(
				boostedMaxSummary.totalResearchExp,
			);
			expect(boostedMaxSummary.totalDreamShards).toBe(
				boostedMaxSummary.researchDreamShards +
					boostedMaxSummary.rankUpDreamShards +
					boostedMaxSummary.skillDreamShards +
					boostedMaxSummary.convertedExpDreamShards,
			);
			// リサーチ報酬が約2倍になること
			expect(boostedMaxSummary.researchDreamShards).toBeGreaterThan(
				normalSummary.researchDreamShards * 1.98,
			);
			expect(boostedMaxSummary.researchDreamShards).toBeLessThan(
				normalSummary.researchDreamShards * 2.02,
			);
		});

		it("イベントのリサーチゆめのかけら倍率と手動倍率（こううんのおこう等）が乗算で合算される", () => {
			const dailyInputs = [
				{
					dayIndex: 0,
					dayTotalEP: 1_000_000,
					sleepScore: 100,
					dreamShardBonusCount: 0,
					researchExpBonusCount: 0,
				},
			];
			const base = calculateResearchRewardSummary({
				fieldIndex: 0,
				isGoodCampTicketSet: false,
				skillDreamShards: 0,
				dailyInputs,
			});
			const eventAndIncense = calculateResearchRewardSummary({
				fieldIndex: 0,
				isGoodCampTicketSet: false,
				skillDreamShards: 0,
				dailyInputs,
				settings: {
					researchDreamShardMultiplier: 2,
				},
				eventResearchDreamShardMultiplier: 2,
			});
			expect(
				Math.abs(
					eventAndIncense.researchDreamShards - base.researchDreamShards * 4,
				),
			).toBeLessThanOrEqual(4);
		});

		it("開始時EPを起点に累積し、ねむけパワーとランクアップ報酬へ反映する", () => {
			const dailyInputs = [
				{
					dayIndex: 0,
					dayTotalEP: 300_000,
					sleepScore: 100,
					dreamShardBonusCount: 0,
					researchExpBonusCount: 0,
				},
			];
			const fromStart = calculateResearchRewardSummary({
				fieldIndex: 0,
				isGoodCampTicketSet: false,
				skillDreamShards: 0,
				dailyInputs,
			});
			const fromMidWeek = calculateResearchRewardSummary({
				fieldIndex: 0,
				isGoodCampTicketSet: false,
				skillDreamShards: 0,
				dailyInputs,
				initialSnorlaxEP: 5_430_000,
			});

			expect(fromMidWeek.finalSnorlaxEP).toBe(5_730_000);
			expect(fromMidWeek.dailyRewards[0].sleepSnorlaxEP).toBe(5_730_000);
			expect(fromMidWeek.dailyRewards[0].drowsyPower).toBe(5_730_000 * 100);
			// 開始時点で到達済みのランク分の報酬は含めず、期間中の増加分だけを数える
			expect(fromMidWeek.rankUpDreamShards).toBe(
				calculateCumulativeRankUpDreamShards(0, 5_730_000) -
					calculateCumulativeRankUpDreamShards(0, 5_430_000),
			);
			expect(fromMidWeek.researchDreamShards).toBeGreaterThan(
				fromStart.researchDreamShards,
			);
			// 不正な開始時EPは 0 として扱う
			expect(
				calculateResearchRewardSummary({
					fieldIndex: 0,
					isGoodCampTicketSet: false,
					skillDreamShards: 0,
					dailyInputs,
					initialSnorlaxEP: -1,
				}).finalSnorlaxEP,
			).toBe(300_000);
		});
	});

	describe("resolveEventDreamShardBonus", () => {
		it("ホリデー2026はリサーチ2倍・スキル2倍、ドリームシャードウィークはリサーチ1倍・スキル1.5倍、イベントなしは1倍", () => {
			const emptyCustom = { target: {}, effects: emptyBonusEffects };
			expect(
				resolveEventDreamShardBonus({
					event: "holiday 2026",
					customEventBonus: emptyCustom,
				}),
			).toEqual({
				researchDreamShardMultiplier: 2,
				skillDreamShardMultiplier: 2,
			});
			expect(
				resolveEventDreamShardBonus({
					event: "dream shard week 3",
					customEventBonus: emptyCustom,
				}),
			).toEqual({
				researchDreamShardMultiplier: 1,
				skillDreamShardMultiplier: 1.5,
			});
			expect(
				resolveEventDreamShardBonus({
					event: "none",
					customEventBonus: emptyCustom,
				}),
			).toEqual({
				researchDreamShardMultiplier: 1,
				skillDreamShardMultiplier: 1,
			});
		});
	});
});
