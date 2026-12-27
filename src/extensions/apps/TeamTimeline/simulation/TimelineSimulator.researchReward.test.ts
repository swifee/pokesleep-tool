import { describe, expect, it } from "vitest";
import PokemonBox, { PokemonBoxItem } from "../../../../util/Box/PokemonBox";
import PokemonIv from "../../../../util/PokemonIv";
import SubSkill from "../../../../util/SubSkill";
import SubSkillList from "../../../../util/SubSkillList";
import { createDefaultCookingSettings } from "../types/CookingTypes";
import { DEFAULT_TIME_SLOTS, MONDAY } from "../types/TimeSlotTypes";
import { createDefaultTimelineBonusSettings } from "../utils/TimelineBonusSettingsBridge";
import {
	calculateSimulationMetricsWithCooking,
	runHelpingSimulation,
	runSimulation,
} from "./TimelineSimulator";

function createPokemon(
	id: number,
	name: string,
	level: number,
	subSkills: { lv10?: SubSkill; lv25?: SubSkill } = {},
): PokemonBoxItem {
	const iv = new PokemonIv({
		pokemonName: name,
		level,
		subSkills: new SubSkillList({
			lv10: subSkills.lv10 ?? null,
			lv25: subSkills.lv25 ?? null,
		}),
	});
	return new PokemonBoxItem(iv, `${name}-${id}`, "", id);
}

describe("TimelineSimulator researchReward integration", () => {
	it("1週間シミュレーションで累積エナジーに基づくリサーチ報酬とランクアップ報酬を算出する", () => {
		const team = [
			createPokemon(1, "Raichu", 50),
			createPokemon(2, "Raichu", 50),
			createPokemon(3, "Raichu", 50),
			createPokemon(4, "Raichu", 50),
			createPokemon(5, "Raichu", 50),
		];
		const box = new PokemonBox(team);
		const bonusSettings = {
			...createDefaultTimelineBonusSettings(),
			fieldIndex: 0,
			fieldBonus: 50,
		};

		const result = runSimulation({
			team,
			timeSlots: DEFAULT_TIME_SLOTS,
			config: {
				seed: 42,
				initialEnergy: 80,
				simulationDays: 7,
				pityProc: true,
				startDayOfWeek: MONDAY,
			},
			bonusSettings,
			box,
		});

		const reward = result.teamSummary.researchReward;
		expect(reward).toBeDefined();
		expect(reward?.dailyRewards).toHaveLength(7);
		expect(reward?.researchDreamShards).toBeGreaterThan(0);
		expect(reward?.rankUpDreamShards).toBeGreaterThan(0);
		expect(reward?.totalResearchExp).toBeGreaterThan(0);
		expect(reward?.totalDreamShards).toBe(
			(reward?.researchDreamShards ?? 0) +
				(reward?.rankUpDreamShards ?? 0) +
				(reward?.skillDreamShards ?? 0) +
				(reward?.convertedExpDreamShards ?? 0),
		);
		// 最終日の累積エナジーは初日より大きく、リサーチ報酬も増える
		expect(reward?.dailyRewards[6].sleepSnorlaxEP).toBeGreaterThan(
			reward?.dailyRewards[0].sleepSnorlaxEP ?? 0,
		);
		expect(reward?.dailyRewards[6].researchDreamShards).toBeGreaterThan(
			reward?.dailyRewards[0].researchDreamShards ?? 0,
		);
	});

	it("就寝チームのゆめのかけらボーナス・リサーチEXPボーナスとカンスト変換が反映される", () => {
		const normalTeam = [
			createPokemon(1, "Raichu", 50),
			createPokemon(2, "Raichu", 50),
			createPokemon(3, "Raichu", 50),
			createPokemon(4, "Raichu", 50),
			createPokemon(5, "Raichu", 50),
		];
		const bonusTeam = [
			createPokemon(1, "Raichu", 50, {
				lv10: new SubSkill("Dream Shard Bonus"),
				lv25: new SubSkill("Research EXP Bonus"),
			}),
			createPokemon(2, "Raichu", 50, {
				lv10: new SubSkill("Dream Shard Bonus"),
				lv25: new SubSkill("Research EXP Bonus"),
			}),
			createPokemon(3, "Raichu", 50),
			createPokemon(4, "Raichu", 50),
			createPokemon(5, "Raichu", 50),
		];
		const bonusSettings = createDefaultTimelineBonusSettings();
		const baseConfig = {
			seed: 100,
			initialEnergy: 80,
			simulationDays: 3,
			pityProc: true,
			startDayOfWeek: MONDAY,
		};

		const normalResult = runSimulation({
			team: normalTeam,
			timeSlots: DEFAULT_TIME_SLOTS,
			config: baseConfig,
			bonusSettings,
			box: new PokemonBox(normalTeam),
		});
		const bonusResult = runSimulation({
			team: bonusTeam,
			timeSlots: DEFAULT_TIME_SLOTS,
			config: baseConfig,
			bonusSettings,
			box: new PokemonBox(bonusTeam),
		});
		const rankMaxResult = runSimulation({
			team: bonusTeam,
			timeSlots: DEFAULT_TIME_SLOTS,
			config: {
				...baseConfig,
				researchRewardSettings: {
					isResearchRankMax: true,
					researchDreamShardMultiplier: 1,
					skillDreamShardMultiplier: 1,
					researchExpMultiplier: 1,
					drowsyPowerMultiplier: 1,
				},
			},
			bonusSettings,
			box: new PokemonBox(bonusTeam),
		});

		const normalReward = normalResult.teamSummary.researchReward;
		const bonusReward = bonusResult.teamSummary.researchReward;
		const rankMaxReward = rankMaxResult.teamSummary.researchReward;

		expect(bonusReward?.dailyRewards[0].dreamShardBonusCount).toBe(2);
		expect(bonusReward?.dailyRewards[0].researchExpBonusCount).toBe(2);
		expect(bonusReward?.researchDreamShards).toBeGreaterThan(
			normalReward?.researchDreamShards ?? 0,
		);
		expect(bonusReward?.totalResearchExp).toBeGreaterThan(
			normalReward?.totalResearchExp ?? 0,
		);
		expect(rankMaxReward?.convertedExpDreamShards).toBe(
			rankMaxReward?.totalResearchExp,
		);
		expect(rankMaxReward?.totalDreamShards).toBe(
			(bonusReward?.totalDreamShards ?? 0) +
				(rankMaxReward?.totalResearchExp ?? 0),
		);
	});

	it("calculateSimulationMetricsWithCooking の結果が runSimulation と完全一致する", () => {
		const team = [
			createPokemon(1, "Charizard", 50),
			createPokemon(2, "Blastoise", 50),
			createPokemon(3, "Venusaur", 50),
			createPokemon(4, "Raichu", 50, {
				lv10: new SubSkill("Dream Shard Bonus"),
			}),
			createPokemon(5, "Gardevoir", 50, {
				lv10: new SubSkill("Research EXP Bonus"),
			}),
		];
		const box = new PokemonBox(team);
		const bonusSettings = {
			...createDefaultTimelineBonusSettings(),
			fieldIndex: 5,
			fieldBonus: 60,
			isGoodCampTicketSet: true,
		};
		const cookingSettings = {
			...createDefaultCookingSettings(),
			enabled: true,
		};
		const config = {
			seed: 777,
			initialEnergy: 80,
			simulationDays: 7,
			pityProc: true,
			startDayOfWeek: MONDAY,
			researchRewardSettings: {
				isResearchRankMax: true,
				researchDreamShardMultiplier: 2,
				skillDreamShardMultiplier: 1,
				researchExpMultiplier: 1.5,
				drowsyPowerMultiplier: 1.5,
			},
		};

		const fullResult = runSimulation({
			team,
			timeSlots: DEFAULT_TIME_SLOTS,
			config,
			bonusSettings,
			box,
			cookingSettings,
		});
		const snapshot = runHelpingSimulation({
			team,
			timeSlots: DEFAULT_TIME_SLOTS,
			config,
			bonusSettings,
			box,
			cookingSettings,
		});
		const metrics = calculateSimulationMetricsWithCooking(
			snapshot,
			cookingSettings,
		);

		expect(metrics.grandTotalEP).toBe(fullResult.teamSummary.grandTotalEP);
		expect(metrics.totalDreamShards).toBe(
			fullResult.teamSummary.researchReward?.totalDreamShards,
		);
		expect(metrics.totalResearchExp).toBe(
			fullResult.teamSummary.researchReward?.totalResearchExp,
		);
	});

	it("ホリデー2026イベントではリサーチゆめのかけらとゆめのかけらゲットSスキルの両方が2倍になる", () => {
		// マルノーム（ゆめのかけらゲットS ランダム / どくタイプ）で氷タイプ以外のポケモンにも2倍が効くことを検証
		const team = [
			createPokemon(1, "Swalot", 50),
			createPokemon(2, "Swalot", 50),
			createPokemon(3, "Swalot", 50),
			createPokemon(4, "Swalot", 50),
			createPokemon(5, "Swalot", 50),
		];
		const box = new PokemonBox(team);
		const normalBonus = {
			...createDefaultTimelineBonusSettings(),
			fieldIndex: 0,
			fieldBonus: 50,
			event: "none",
		};
		const holidayBonus = {
			...normalBonus,
			event: "holiday 2026",
		};
		const config = {
			seed: 2026,
			initialEnergy: 80,
			simulationDays: 3,
			pityProc: true,
			startDayOfWeek: MONDAY,
		};

		const normalResult = runSimulation({
			team,
			timeSlots: DEFAULT_TIME_SLOTS,
			config,
			bonusSettings: normalBonus,
			box,
		});
		const holidayResult = runSimulation({
			team,
			timeSlots: DEFAULT_TIME_SLOTS,
			config,
			bonusSettings: holidayBonus,
			box,
		});

		const normalReward = normalResult.teamSummary.researchReward;
		const holidayReward = holidayResult.teamSummary.researchReward;

		expect(normalReward).toBeDefined();
		expect(holidayReward).toBeDefined();
		// スキルゆめのかけらが2倍になること（マルノームは氷タイプでないため発動回数・EPは同じでかけら量のみ2倍）
		expect(normalReward?.skillDreamShards ?? 0).toBeGreaterThan(0);
		expect(holidayReward?.skillDreamShards).toBe(
			(normalReward?.skillDreamShards ?? 0) * 2,
		);
		// 睡眠リサーチゆめのかけらも約2倍になること（丸め誤差±日数分を許容）
		expect(
			Math.abs(
				(holidayReward?.researchDreamShards ?? 0) -
					(normalReward?.researchDreamShards ?? 0) * 2,
			),
		).toBeLessThanOrEqual(3);

		// 料理再計算経路（calculateSimulationMetricsWithCooking）でも holiday 2026 の2倍が一致すること
		const cookingSettings = {
			...createDefaultCookingSettings(),
			enabled: true,
		};
		const holidayWithCooking = runSimulation({
			team,
			timeSlots: DEFAULT_TIME_SLOTS,
			config,
			bonusSettings: holidayBonus,
			box,
			cookingSettings,
		});
		const snapshot = runHelpingSimulation({
			team,
			timeSlots: DEFAULT_TIME_SLOTS,
			config,
			bonusSettings: holidayBonus,
			box,
			cookingSettings,
		});
		const metrics = calculateSimulationMetricsWithCooking(
			snapshot,
			cookingSettings,
		);
		expect(metrics.totalDreamShards).toBe(
			holidayWithCooking.teamSummary.researchReward?.totalDreamShards,
		);
	});
});

describe("TimelineSimulator start time (mid-day start)", () => {
	const WEDNESDAY = 3 as const;
	function createTeams() {
		const normalTeam = [1, 2, 3, 4, 5].map((id) =>
			createPokemon(id, "Raichu", 50),
		);
		const bonusMembers = [11, 12].map((id) =>
			createPokemon(id, "Raichu", 50, {
				lv10: new SubSkill("Dream Shard Bonus"),
				lv25: new SubSkill("Research EXP Bonus"),
			}),
		);
		return { normalTeam, bonusMembers };
	}

	it("夜21時開始では初日の活動・料理は開始後だけになり、最初のリサーチはその夜の就寝編成で数える", () => {
		const { normalTeam, bonusMembers } = createTeams();
		const box = new PokemonBox([...normalTeam, ...bonusMembers]);
		const cookingSettings = {
			...createDefaultCookingSettings(),
			enabled: true,
		};
		const result = runSimulation({
			team: normalTeam,
			timeSlots: DEFAULT_TIME_SLOTS,
			config: {
				seed: 42,
				initialEnergy: 50,
				simulationDays: 3,
				pityProc: true,
				startDayOfWeek: WEDNESDAY,
				initialSnorlaxEP: 5_430_000,
				startTimeMinutes: 21 * 60,
			},
			bonusSettings: createDefaultTimelineBonusSettings(),
			box,
			cookingSettings,
			swaps: [
				// 初日の就寝でボーナス持ち2体へ入れ替える
				{
					dayIndex: 0,
					slotId: "slot-5-end",
					teamSlotIndex: 0,
					newPokemonId: 11,
					initialEnergy: 100,
				},
				{
					dayIndex: 0,
					slotId: "slot-5-end",
					teamSlotIndex: 1,
					newPokemonId: 12,
					initialEnergy: 100,
				},
				// 最終日の就寝で通常編成へ戻す
				{
					dayIndex: 2,
					slotId: "slot-5-end",
					teamSlotIndex: 0,
					newPokemonId: 1,
					initialEnergy: 100,
				},
				{
					dayIndex: 2,
					slotId: "slot-5-end",
					teamSlotIndex: 1,
					newPokemonId: 2,
					initialEnergy: 100,
				},
			],
		});

		// 初日は就寝スロット（21:00〜23:00の2時間）だけが計算される
		const day0SlotIds = [...result.slotResults.keys()].filter((id) =>
			id.endsWith("__day0"),
		);
		expect(day0SlotIds).toEqual(["slot-5-end__day0"]);
		const day0Results = result.slotResults.get("slot-5-end__day0") ?? [];
		expect(day0Results[0]?.durationMinutes).toBe(120);
		// 初日の料理はない（開始前の朝食・昼食・夕食は作らない）
		const cookingSlotIds = (result.cookingResult?.events ?? []).map(
			(event) => event.mealSlotId,
		);
		expect(cookingSlotIds.some((id) => id.endsWith("__day0"))).toBe(false);
		expect(cookingSlotIds.some((id) => id.endsWith("__day1"))).toBe(true);

		const reward = result.teamSummary.researchReward;
		expect(reward?.dailyRewards).toHaveLength(3);
		// 最初のリサーチはその夜の就寝編成（ボーナス2体）で数える
		expect(reward?.dailyRewards[0].dreamShardBonusCount).toBe(2);
		expect(reward?.dailyRewards[0].researchExpBonusCount).toBe(2);
		expect(reward?.dailyRewards[1].dreamShardBonusCount).toBe(2);
		// 最終日もその夜の編成（通常編成）で数える
		expect(reward?.dailyRewards[2].dreamShardBonusCount).toBe(0);
		// 累積EPは開始時EPを起点に、初日は開始後の増加分だけが乗る
		expect(reward?.dailyRewards[0].sleepSnorlaxEP).toBeGreaterThan(5_430_000);
		expect(
			(reward?.dailyRewards[0].sleepSnorlaxEP ?? 0) - 5_430_000,
		).toBeLessThan(
			(reward?.dailyRewards[1].sleepSnorlaxEP ?? 0) -
				(reward?.dailyRewards[0].sleepSnorlaxEP ?? 0),
		);
	});

	it("開始前の入れ替えは開始時点の編成として反映される", () => {
		const { normalTeam, bonusMembers } = createTeams();
		const box = new PokemonBox([...normalTeam, ...bonusMembers]);
		const result = runSimulation({
			team: normalTeam,
			timeSlots: DEFAULT_TIME_SLOTS,
			config: {
				seed: 42,
				initialEnergy: 50,
				simulationDays: 2,
				pityProc: true,
				startDayOfWeek: WEDNESDAY,
				startTimeMinutes: 21 * 60,
			},
			bonusSettings: createDefaultTimelineBonusSettings(),
			box,
			swaps: [
				// 昼食時（開始前）に入れ替えた編成が21時時点の編成になる
				{
					dayIndex: 0,
					slotId: "slot-2",
					teamSlotIndex: 0,
					newPokemonId: 11,
					initialEnergy: 100,
				},
				{
					dayIndex: 0,
					slotId: "slot-2",
					teamSlotIndex: 1,
					newPokemonId: 12,
					initialEnergy: 100,
				},
			],
		});

		const day0Results = result.slotResults.get("slot-5-end__day0") ?? [];
		expect(day0Results.map((entry) => entry.pokemonId)).toContain(11);
		expect(day0Results.map((entry) => entry.pokemonId)).toContain(12);
		expect(
			result.teamSummary.researchReward?.dailyRewards[0].dreamShardBonusCount,
		).toBe(2);
	});

	it("就寝後（23:30）開始では初日の増加EPは0で、その夜のリサーチから数える", () => {
		const { normalTeam, bonusMembers } = createTeams();
		const box = new PokemonBox([...normalTeam, ...bonusMembers]);
		const result = runSimulation({
			team: normalTeam,
			timeSlots: DEFAULT_TIME_SLOTS,
			config: {
				seed: 42,
				initialEnergy: 50,
				simulationDays: 2,
				pityProc: true,
				startDayOfWeek: WEDNESDAY,
				initialSnorlaxEP: 5_430_000,
				startTimeMinutes: 23 * 60 + 30,
			},
			bonusSettings: createDefaultTimelineBonusSettings(),
			box,
			swaps: [
				{
					dayIndex: 0,
					slotId: "slot-5-end",
					teamSlotIndex: 0,
					newPokemonId: 11,
					initialEnergy: 100,
				},
				{
					dayIndex: 0,
					slotId: "slot-5-end",
					teamSlotIndex: 1,
					newPokemonId: 12,
					initialEnergy: 100,
				},
			],
		});

		const reward = result.teamSummary.researchReward;
		expect(reward?.dailyRewards).toHaveLength(2);
		expect(reward?.dailyRewards[0].sleepSnorlaxEP).toBe(5_430_000);
		expect(reward?.dailyRewards[0].dreamShardBonusCount).toBe(2);
		expect(reward?.dailyRewards[1].sleepSnorlaxEP).toBeGreaterThan(5_430_000);
	});

	it("開始時刻未設定では従来通りの結果になる", () => {
		const { normalTeam } = createTeams();
		const box = new PokemonBox(normalTeam);
		const baseConfig = {
			seed: 42,
			initialEnergy: 50,
			simulationDays: 3,
			pityProc: true,
			startDayOfWeek: WEDNESDAY,
		};
		const legacy = runSimulation({
			team: normalTeam,
			timeSlots: DEFAULT_TIME_SLOTS,
			config: baseConfig,
			bonusSettings: createDefaultTimelineBonusSettings(),
			box,
		});
		const unset = runSimulation({
			team: normalTeam,
			timeSlots: DEFAULT_TIME_SLOTS,
			config: { ...baseConfig, startTimeMinutes: null },
			bonusSettings: createDefaultTimelineBonusSettings(),
			box,
		});
		expect(unset.teamSummary.grandTotalEP).toBe(
			legacy.teamSummary.grandTotalEP,
		);
		expect([...unset.slotResults.keys()]).toEqual([
			...legacy.slotResults.keys(),
		]);
	});
});
