/**
 * TimelineSimulator.ts
 * シミュレーションを統合実行するモジュール
 */

import { getEventBonus } from "../../../../data/events";
import { isExpertField } from "../../../../data/fields";
import type {
	IngredientName,
	PokemonSpecialty,
} from "../../../../data/pokemons";
import type PokemonBox from "../../../../util/Box/PokemonBox";
import type { PokemonBoxItem } from "../../../../util/Box/PokemonBox";
import { ingredientStrength } from "../../../../util/PokemonRp";
import PokemonStrength, {
	calcBerryStrengthBonus,
	type StrengthParameter,
} from "../../../../util/PokemonStrength";
import type {
	CookingCategory,
	CookingEventResult,
	CookingSimulationResult,
	CookingSimulationSettings,
} from "../types/CookingTypes";
import {
	normalizeResearchRewardSettings,
	type ResearchRewardSettings,
} from "../types/ResearchRewardTypes";
import type { TimelineBonusSettings } from "../types/TimelineBonusSettingsTypes";
import {
	type DailySummary,
	getDisplayLabel,
	getMealType,
	MEAL_LABELS,
	type NoCollectCellSetting,
	normalizeInitialSnorlaxEP,
	normalizeStartTimeMinutes,
	type PokemonSwap,
	resolveStartDayOfWeek,
	type SimulationConfig,
	type SimulationResult,
	SWAP_NONE_POKEMON_ID,
	type TimeSlot,
	type TimeSlotResult,
	type Weekday,
} from "../types/TimeSlotTypes";
import {
	applyBerryZoneRateGains,
	type BerryZoneState,
	distributeBerryZoneBonusEP,
	getBerryZoneMultiplierForType,
	INITIAL_BERRY_ZONE_STATE,
} from "../utils/BerryZoneUtils";
import { HUGE_MAGO_BERRY_TYPE } from "../utils/HugeMagoBerryUtils";
import {
	buildDailyResearchInputsFromTimeline,
	calculateResearchRewardSummary,
	resolveEventDreamShardBonus,
} from "../utils/ResearchRewardCalculator";
import { buildStrengthParameterFromTimelineBonusSettings } from "../utils/TimelineBonusSettingsBridge";
import {
	buildExpandedTimeline,
	dayCyclePositionMinutes,
	type ExpandedTimelineSlot,
} from "../utils/TimelineDayExpansion";
import { normalizeTimelinePokemon } from "../utils/TimelinePokemonUtils";
import {
	calculateDuration,
	formatTime,
	isSleepingSlot,
	parseTime,
} from "../utils/TimeSlotUtils";
import { isSundayForDayIndex } from "../utils/WeekdayUtils";
import {
	addIngredientsToBag,
	applyGreatSuccessMultiplier,
	computeInitialIngredientAttributedEP,
	computeLeftoverIngredients,
	computePokemonCookingAttributions,
	createBagIngredientSnapshot,
	createIngredientBag,
	deductIngredientCountsFromBag,
	executeMealCooking,
	getAvailableIngredientCount,
	planExtraIngredientsByEvent,
} from "./CookingSimulator";
import {
	calculateWakeRecovery,
	DEFAULT_MAX_ENERGY as ENERGY_MAX_NORMAL,
	ERB_MAX_ENERGY,
	MAX_ENERGY,
	type WakeRecoveryInput,
} from "./EnergyCalculator";
import {
	applyBerryZoneMultiplier,
	calculateBerryEP,
	calculateDailySummary,
	calculateHugeMagoBerryEP,
	calculateIngredientEP,
	calculateTeamSummary,
	type DailySummaryBonusContext,
} from "./EnergyPointCalculator";
import {
	calculateHelp,
	getEffectiveMaxInventory,
	type HelpBonusContext,
	type HelpInput,
} from "./HelpCalculator";
import SeededRandom from "./SeededRandom";
import {
	type PokemonSkillBonusContext,
	processSkillTriggers,
	type SkillEffectResult,
	type TeamSkillBonusContext,
} from "./SkillEffectProcessor";

const INACTIVE_WAKE_RECOVERY_DIVISOR = 20;
const BAG_COUNT_EPSILON = 1e-9;
/** ポケモン ID から乱数列を決めるときの乗数（32bit の黄金比ハッシュ） */
const POKEMON_RANDOM_STREAM_MULTIPLIER = 0x9e3779b1;

/** ポケモン ID ごとに固定した乱数列のシード */
function createPokemonRandomSeed(baseSeed: number, pokemonId: number): number {
	return (
		(baseSeed + Math.imul(pokemonId, POKEMON_RANDOM_STREAM_MULTIPLIER)) >>> 0
	);
}

const MIXED_RECIPE_NAME_BY_CATEGORY: Record<CookingCategory, string> = {
	curry: "mixedCurry",
	salad: "mixedSalad",
	dessert: "mixedJuice",
};

function toTimelineCellKey(
	dayIndex: number,
	slotId: string,
	teamSlotIndex: number,
): string {
	return `${dayIndex}:${slotId}:${teamSlotIndex}`;
}

function addIngredientResultsToMap(
	target: Map<IngredientName, number>,
	ingredients: readonly { name: IngredientName; count: number }[],
): void {
	for (const ingredient of ingredients) {
		target.set(
			ingredient.name,
			(target.get(ingredient.name) ?? 0) + ingredient.count,
		);
	}
}

function ingredientMapToResultArray(
	map: ReadonlyMap<IngredientName, number>,
): { name: IngredientName; count: number }[] {
	return [...map.entries()].map(([name, count]) => ({ name, count }));
}

function sumIngredientCounts(
	ingredients: readonly { count: number }[],
): number {
	return ingredients.reduce((sum, ingredient) => sum + ingredient.count, 0);
}

function normalizeDiscreteCount(value: number): number {
	return Math.max(0, Math.round(value));
}

function getCookingEventBonusPercent(
	bonusSettings: TimelineBonusSettings,
): number {
	const dishBonus = getEventBonus(
		bonusSettings.event,
		bonusSettings.customEventBonus,
	).dish;
	return Math.round((dishBonus - 1) * 100);
}

/**
 * イベントによる鍋容量倍率を取得する。
 */
function getPotSizeEventMultiplier(
	bonusSettings: TimelineBonusSettings,
): number {
	return getEventBonus(bonusSettings.event, bonusSettings.customEventBonus)
		.potSize;
}

export interface SimulationAnalysisOptions {
	disabledPokemonIds?: readonly number[];
	keepDisabledPokemonTargetable?: boolean;
	suppressEnergyDeltaSkillPokemonIds?: readonly number[];
	disableEnergyRecoveryBonus?: boolean;
	disableHelpingBonus?: boolean;
	/**
	 * ポケモンごとの乱数列をポケモン ID から決め、入れ替えで再登場しても同じ列を
	 * 続ける。編成の違う候補を同じシードで比べる（共通乱数）ときに使う。
	 * 既定ではチーム枠の位置と時間帯番号から乱数列を決める（従来どおり）。
	 */
	perPokemonRandomStreams?: boolean;
}

/** シミュレーション入力 */
export interface SimulationInput {
	/** チーム（5スロット、nullは空きスロット） */
	team: (PokemonBoxItem | null)[];
	/** 時間帯設定 */
	timeSlots: TimeSlot[];
	/** シミュレーション設定 */
	config: SimulationConfig;
	/** ボーナス設定（フィールド/イベント/キャンチケ/レシピ） */
	bonusSettings: TimelineBonusSettings;
	/** ポケモン入れ替え設定（オプショナル） */
	swaps?: PokemonSwap[];
	/** セル単位の「回収しない」設定（オプショナル） */
	noCollectCells?: NoCollectCellSetting[];
	/** ボックス（入れ替え時のポケモン取得用、オプショナル） */
	box?: PokemonBox;
	/** 追加分析用オプション */
	analysisOptions?: SimulationAnalysisOptions;
	/** 料理シミュレーション設定（オプショナル） */
	cookingSettings?: CookingSimulationSettings;
	/**
	 * ボーナス設定から構築済みの StrengthParameter（オプショナル）。
	 * 省略時は個体値計算機の保存設定（localStorage）とボーナス設定から構築する。
	 * Web Worker など localStorage を持たない環境では必ず指定する。
	 */
	strengthParameter?: StrengthParameter;
	/**
	 * 結果へ埋め込む表示名（スキル対象名など）の解決関数（オプショナル）。
	 * 省略時はニックネーム、なければ内部名（英語名）を使う。
	 */
	resolvePokemonName?: PokemonNameResolver;
}

/** 結果へ埋め込むポケモン表示名を解決する関数 */
export type PokemonNameResolver = (pokemon: PokemonBoxItem) => string;

/** 表示名解決の既定動作（ニックネーム優先、なければ内部名） */
export function resolveDefaultPokemonName(pokemon: PokemonBoxItem): string {
	return pokemon.nickname || pokemon.iv.pokemonName;
}

/** ポケモンの状態（シミュレーション中の内部管理用） */
interface PokemonState {
	pokemon: PokemonBoxItem;
	slotIndex: number;
	currentEnergy: number;
	random: SeededRandom;
	/** 睡眠開始時刻（起床回復計算用） */
	sleepStartTime: string | null;
	/** 累積睡眠スコア（1日上限100） */
	usedSleepScore: number;

	// 新規追加
	/** 現在のスキルストック数 */
	skillStock: number;
	/** 現在の所持数（きのみ+食材の合計） */
	inventoryCount: number;
	/** 回収待ちのきのみ所持数 */
	carriedBerryCount: number;
	/** 回収待ちのとてもおおきなマゴのみ所持数 */
	carriedHugeMagoBerryCount: number;
	/** 回収待ちのおてつだい食材 */
	carriedHelpIngredients: Map<IngredientName, number>;
	/** 回収待ちのスキル食材 */
	carriedSkillIngredients: Map<IngredientName, number>;
	/** おてつだい周期の余り秒数（次スロットへ持ち越し） */
	bankedTimeSeconds: number;
	/** 最後のスキル発動からの連続不発回数（天井カウンタ、スロット・日をまたいで持ち越し） */
	helpsSinceLastSkill: number;
	/** スキルストック上限（specialtyから計算） */
	maxSkillStock: number;
	/** 最大所持数（carryLimitから計算） */
	maxInventory: number;
	/** Charge Strength S (Stockpile) の蓄積数 */
	stockpileCount: number;
	/** Berry Burst (Disguise) の大成功ロック */
	berryBurstDisguiseLocked: boolean;
}

interface PokemonBonusContext {
	help: HelpBonusContext;
	skill: PokemonSkillBonusContext;
	dailySummary: DailySummaryBonusContext;
	/**
	 * とてもおおきなマゴのみ用のボーナスコンテキスト。
	 * 好みのきのみ補正はポケモン自身のタイプではなくマゴのみ（エスパー）で判定する。
	 */
	hugeMagoBerry: DailySummaryBonusContext;
}

/**
 * チーム内のHelping Bonus保持ポケモン数をカウント
 */
export function getTeamHelpingBonusCount(team: PokemonBoxItem[]): number {
	return team.filter((pokemon) =>
		pokemon.iv.activeSubSkills.some((s) => s.name === "Helping Bonus"),
	).length;
}

/**
 * チーム内のEnergy Recovery Bonus保持ポケモン数をカウント
 */
export function getTeamEnergyRecoveryBonusCount(
	team: PokemonBoxItem[],
	options?: {
		disabledPokemonIds?: ReadonlySet<number>;
		disableEnergyRecoveryBonus?: boolean;
	},
): number {
	if (options?.disableEnergyRecoveryBonus) {
		return 0;
	}
	return team.filter(
		(pokemon) =>
			!(options?.disabledPokemonIds?.has(pokemon.id) ?? false) &&
			pokemon.iv.activeSubSkills.some(
				(s) => s.name === "Energy Recovery Bonus",
			),
	).length;
}

/**
 * ポケモンがEnergy Recovery Bonusを持っているか判定
 */
function hasEnergyRecoveryBonus(
	pokemon: PokemonBoxItem,
	options?: {
		disabledPokemonIds?: ReadonlySet<number>;
		disableEnergyRecoveryBonus?: boolean;
	},
): boolean {
	if (options?.disableEnergyRecoveryBonus) {
		return false;
	}
	if (options?.disabledPokemonIds?.has(pokemon.id)) {
		return false;
	}
	return pokemon.iv.activeSubSkills.some(
		(s) => s.name === "Energy Recovery Bonus",
	);
}

/**
 * とくいなものからスキルストック上限を取得
 */
function getMaxSkillStock(specialty: PokemonSpecialty): number {
	switch (specialty) {
		case "Skills":
		case "All":
			return 2;
		default:
			return 1;
	}
}

function buildPokemonBonusContext(
	pokemon: PokemonBoxItem,
	bonusSettings: TimelineBonusSettings,
	strengthParameter: StrengthParameter,
	skillDreamShardMultiplier: number = 1,
): PokemonBonusContext {
	const strength = new PokemonStrength(pokemon.iv, strengthParameter);
	const bonus = strength.bonusEffects;
	const isExpertMode = isExpertField(strengthParameter.fieldIndex);
	const isMainBerry =
		isExpertMode &&
		strengthParameter.favoriteType[0] === pokemon.iv.pokemon.type;
	const isFavoriteBerry =
		isExpertMode &&
		strengthParameter.favoriteType.includes(pokemon.iv.pokemon.type);

	return {
		help: {
			skillTriggerBonus: bonus.skillTrigger,
			berryBonus: bonus.berry,
			ingredientBonus: bonus.ingredient,
			carryLimitAdd: bonus.carryLimitAdd,
			carryLimitMultiplier: bonus.carryLimitMul,
			isGoodCampTicketSet: bonusSettings.isGoodCampTicketSet,
			isMainBerry,
			isNonFavoriteBerry: isExpertMode && !isFavoriteBerry,
			fieldIndex: strengthParameter.fieldIndex,
			// とてもおおきなマゴのみは選択中のイベントの bigBerry から上流が解決する
			hugeMagoBerryPickupRate:
				bonus.eventItemType === "bigBerry" ? bonus.eventItemRate : 0,
			hugeMagoBerryPickupCount:
				bonus.eventItemType === "bigBerry" ? bonus.eventItemCount : 0,
		},
		skill: {
			skillTriggerBonus: bonus.skillTrigger,
			skillLevelBonus: bonus.skillLevel,
			ingredientMagnetMultiplier: bonus.ingredientMagnet,
			ingredientDrawMultiplier: bonus.ingredientDraw,
			skillIngredientMultiplier: bonus.skillIngredient,
			dreamShardMultiplier: skillDreamShardMultiplier,
			mainSkillDreamShardMultiplier: bonus.dreamShard,
			berryBurstMultiplier: bonus.berryBurst,
			berryStrengthBonus: strength.berryStrengthBonus,
		},
		dailySummary: {
			fieldBonus: bonusSettings.fieldBonus,
			berryStrengthBonus: strength.berryStrengthBonus,
			recipeBonus: bonusSettings.recipeBonus,
			recipeLevel: bonusSettings.recipeLevel,
			dishBonus: bonus.dish,
		},
		hugeMagoBerry: {
			fieldBonus: bonusSettings.fieldBonus,
			berryStrengthBonus: calcBerryStrengthBonus(
				HUGE_MAGO_BERRY_TYPE,
				strengthParameter,
			),
			recipeBonus: bonusSettings.recipeBonus,
			recipeLevel: bonusSettings.recipeLevel,
			dishBonus: bonus.dish,
		},
	};
}

function getBaselineUsageCounts(
	event: CookingEventResult,
): { name: IngredientName; count: number }[] {
	return event.ingredientsUsed.map((usage) => ({
		name: usage.name,
		count: usage.count,
	}));
}

function applyExtraIngredientsToBaselineEvents(
	expandedSlots: { slot: TimeSlot; dayIndex: number }[],
	slotResults: Map<string, TimeSlotResult[]>,
	baselineEvents: readonly CookingEventResult[],
	cookingSettings: CookingSimulationSettings,
	bonusSettings: TimelineBonusSettings,
	eventBonus: number,
): CookingEventResult[] {
	const bag = createIngredientBag(cookingSettings.initialIngredients);
	const excludedExtraIngredientSet = new Set<IngredientName>(
		Object.entries(cookingSettings.disabledExtraIngredients)
			.filter(([, disabled]) => disabled === true)
			.map(([ingredientName]) => ingredientName as IngredientName),
	);
	const planByEvent = planExtraIngredientsByEvent(baselineEvents, {
		excludedIngredientNames: excludedExtraIngredientSet,
	});
	const bonusMultiplier =
		(1 + bonusSettings.fieldBonus / 100) * (1 + eventBonus / 100);
	const updatedEvents: CookingEventResult[] = [];

	let mealIndex = 0;
	for (const expandedSlot of expandedSlots) {
		const slot = expandedSlot.slot;
		const results = slotResults.get(slot.id);

		if (results) {
			for (const result of results) {
				if (result.ingredients.length > 0) {
					addIngredientsToBag(bag, result.pokemonId, result.ingredients);
				}
				if (result.skillIngredients && result.skillIngredients.length > 0) {
					addIngredientsToBag(bag, result.pokemonId, result.skillIngredients);
				}
			}
		}

		const isMealSlot = slot.hasMeal !== undefined ? slot.hasMeal : false;
		if (!isMealSlot) {
			continue;
		}

		const baselineEvent = baselineEvents[mealIndex];
		if (!baselineEvent) {
			mealIndex += 1;
			continue;
		}

		const bagIngredientsBeforeCooking = createBagIngredientSnapshot(bag);

		const replayedIngredientsUsed = deductIngredientCountsFromBag(
			bag,
			getBaselineUsageCounts(baselineEvent),
		);

		const plannedExtras = planByEvent[mealIndex] ?? [];
		let remainingPotCapacity = normalizeDiscreteCount(
			baselineEvent.remainingPotCapacity,
		);
		const appliedExtraCounts: { name: IngredientName; count: number }[] = [];

		for (const planned of plannedExtras) {
			if (remainingPotCapacity <= BAG_COUNT_EPSILON) {
				break;
			}
			const availableCount = getAvailableIngredientCount(bag, planned.name);
			const appliedCount = Math.min(
				planned.count,
				availableCount,
				remainingPotCapacity,
			);
			if (appliedCount <= BAG_COUNT_EPSILON) {
				continue;
			}
			appliedExtraCounts.push({
				name: planned.name,
				count: appliedCount,
			});
			remainingPotCapacity -= appliedCount;
		}

		const replayedExtraIngredientsUsed = deductIngredientCountsFromBag(
			bag,
			appliedExtraCounts,
		);
		const extraIngredientCount = replayedExtraIngredientsUsed.reduce(
			(sum, usage) => sum + usage.count,
			0,
		);
		const extraRawStrength = replayedExtraIngredientsUsed.reduce(
			(sum, usage) => sum + ingredientStrength[usage.name] * usage.count,
			0,
		);
		const extraFinalStrength = Math.round(extraRawStrength * bonusMultiplier);

		let recipeName = baselineEvent.recipeName;
		let eBase = baselineEvent.eBase;
		let eDisplay = baselineEvent.eDisplay;
		let eFinal = baselineEvent.eFinal;
		let cookingEP = baselineEvent.cookingEP;

		if (baselineEvent.recipeName == null) {
			if (extraRawStrength > BAG_COUNT_EPSILON) {
				const mixedRecipeName =
					MIXED_RECIPE_NAME_BY_CATEGORY[cookingSettings.category];
				const mixedBase = Math.round(extraRawStrength);
				const mixedFinal = Math.round(mixedBase * bonusMultiplier);
				recipeName = mixedRecipeName;
				eBase = mixedBase;
				eDisplay = mixedBase;
				eFinal = mixedFinal;
				cookingEP = applyGreatSuccessMultiplier(
					mixedFinal,
					baselineEvent.isGreatSuccess,
					baselineEvent.greatSuccessMultiplier,
				);
			} else {
				recipeName = null;
				eBase = 0;
				eDisplay = 0;
				eFinal = 0;
				cookingEP = 0;
			}
		} else if (extraRawStrength > BAG_COUNT_EPSILON) {
			eFinal = baselineEvent.eFinal + extraFinalStrength;
			cookingEP = applyGreatSuccessMultiplier(
				eFinal,
				baselineEvent.isGreatSuccess,
				baselineEvent.greatSuccessMultiplier,
			);
		}

		updatedEvents.push({
			...baselineEvent,
			recipeName,
			eBase,
			eDisplay,
			eFinal,
			cookingEP,
			ingredientsUsed: replayedIngredientsUsed,
			extraIngredientsUsed: replayedExtraIngredientsUsed,
			bagIngredientsBeforeCooking,
			bagIngredientsBeforeCookingWithoutExtra:
				baselineEvent.bagIngredientsBeforeCooking,
			remainingPotCapacity: normalizeDiscreteCount(
				baselineEvent.remainingPotCapacity - extraIngredientCount,
			),
		});

		mealIndex += 1;
	}

	return updatedEvents;
}

/**
 * 料理シミュレーションのポスト処理を実行する
 *
 * スロット結果を時系列で走査し、食材をバッグに蓄積しながら
 * 各食事タイミングで最適な料理を選択・作成する。
 * 各時間帯では「その時間帯の回収（チェック）→料理」の順で処理する。
 * 日曜にあたる日は鍋容量2倍・大成功率30%・大成功EP3倍の料理ルールを適用する。
 * 日曜の最後の食事は展開時に就寝スロットへ移されている
 * （`buildExpandedTimeline`）ので、就寝時の回収分も鍋に入る。
 */
function runCookingPostProcess(
	expandedSlots: { slot: TimeSlot; dayIndex: number }[],
	slotResults: Map<string, TimeSlotResult[]>,
	cookingSettings: CookingSimulationSettings,
	bonusSettings: TimelineBonusSettings,
	baseSeed: number,
	startDayOfWeek: Weekday,
): CookingSimulationResult {
	const bag = createIngredientBag(cookingSettings.initialIngredients);
	const cookingRandom = new SeededRandom(baseSeed + 9999);
	const cookingEventBonus = getCookingEventBonusPercent(bonusSettings);
	const potSizeMultiplier = getPotSizeEventMultiplier(bonusSettings);
	const disabledRecipeSet = new Set<string>(
		Object.entries(cookingSettings.disabledRecipes)
			.filter(([, disabled]) => disabled === true)
			.map(([recipeName]) => recipeName),
	);

	let cookingPowerUpBonus = 0;
	let tastyChanceAccumulated = 0;

	const baselineEvents: CookingEventResult[] = [];
	const mealDayIndices: number[] = [];

	for (const expandedSlot of expandedSlots) {
		const slot = expandedSlot.slot;
		const results = slotResults.get(slot.id);

		if (results) {
			// Collect ingredients from this slot's results into the bag
			for (const result of results) {
				// Add regular ingredients
				if (result.ingredients.length > 0) {
					addIngredientsToBag(bag, result.pokemonId, result.ingredients);
				}
				// Add skill ingredients
				if (result.skillIngredients && result.skillIngredients.length > 0) {
					addIngredientsToBag(bag, result.pokemonId, result.skillIngredients);
				}
				// Accumulate cooking power up
				cookingPowerUpBonus += result.cookingPotCapacityIncrease ?? 0;
				// Accumulate tasty chance
				tastyChanceAccumulated += result.tastyChanceIncreasePercent ?? 0;
			}
		}

		// Check if this is a meal slot
		const isMealSlot = slot.hasMeal !== undefined ? slot.hasMeal : false;

		if (isMealSlot) {
			const mealType = getMealType(slot.time);
			const { result, newTastyChanceAccumulated } = executeMealCooking({
				bag,
				category: cookingSettings.category,
				recipeLevels: cookingSettings.recipeLevels as Record<string, number>,
				basePotCapacity: cookingSettings.basePotCapacity,
				isGoodCampTicket: bonusSettings.isGoodCampTicketSet,
				potSizeMultiplier,
				isSunday: isSundayForDayIndex(startDayOfWeek, expandedSlot.dayIndex),
				cookingPowerUpBonus,
				tastyChanceAccumulated,
				fieldBonus: bonusSettings.fieldBonus,
				eventBonus: cookingEventBonus,
				disabledRecipes: disabledRecipeSet,
				random: cookingRandom,
				mealSlotId: slot.id,
				mealType,
			});

			baselineEvents.push(result);
			mealDayIndices.push(expandedSlot.dayIndex);

			// Reset cooking power up bonus after cooking
			cookingPowerUpBonus = 0;
			// Update tasty chance (resets only on great success)
			tastyChanceAccumulated = newTastyChanceAccumulated;
		}
	}

	// 1回目計算時点のあまり食材を固定表示用として保持
	const leftoverIngredients = computeLeftoverIngredients(bag);

	// 2回目: あまり食材を各料理へ後配分
	const allEvents = applyExtraIngredientsToBaselineEvents(
		expandedSlots,
		slotResults,
		baselineEvents,
		cookingSettings,
		bonusSettings,
		cookingEventBonus,
	);

	// Build daily cooking summaries from replayed events
	const dayEventsMap = new Map<number, CookingEventResult[]>();
	for (let i = 0; i < allEvents.length; i++) {
		const event = allEvents[i];
		const dayIndex = mealDayIndices[i] ?? 0;
		const events = dayEventsMap.get(dayIndex) ?? [];
		events.push(event);
		dayEventsMap.set(dayIndex, events);
	}
	const dailySummaries = [...dayEventsMap.entries()]
		.sort(([a], [b]) => a - b)
		.map(([, events]) => ({
			events,
			totalCookingEP: events.reduce((sum, e) => sum + e.cookingEP, 0),
			greatSuccessCount: events.filter((e) => e.isGreatSuccess).length,
		}));

	const pokemonAttributions = computePokemonCookingAttributions(allEvents);
	const totalCookingEP = allEvents.reduce((sum, e) => sum + e.cookingEP, 0);
	const totalInitialIngredientEP =
		computeInitialIngredientAttributedEP(allEvents);

	return {
		events: allEvents,
		dailySummaries,
		pokemonAttributions,
		leftoverIngredients,
		totalCookingEP,
		totalInitialIngredientEP,
	};
}

interface CoreSimulationOutput {
	result: SimulationResult;
	simulationDays: number;
	dayNonCookingEP: number[];
	dayIngredientEP: number[];
	expandedSlots: ExpandedTimelineSlot[];
}

/**
 * シミュレーションを実行
 */
export function runSimulation(input: SimulationInput): SimulationResult {
	return runSimulationCore(input).result;
}

/**
 * シミュレーション本体。日別の非料理EP・食材EPも併せて返す。
 */
function runSimulationCore(input: SimulationInput): CoreSimulationOutput {
	const {
		team,
		timeSlots,
		config,
		bonusSettings,
		swaps = [],
		noCollectCells = [],
		box,
		analysisOptions,
	} = input;
	const disabledPokemonIds = new Set<number>(
		analysisOptions?.disabledPokemonIds ?? [],
	);
	const keepDisabledPokemonTargetable =
		analysisOptions?.keepDisabledPokemonTargetable !== false;
	const suppressEnergyDeltaSkillPokemonIds = new Set<number>(
		analysisOptions?.suppressEnergyDeltaSkillPokemonIds ?? [],
	);
	const perPokemonRandomStreams =
		analysisOptions?.perPokemonRandomStreams === true;
	const energyRecoveryOptions = {
		disabledPokemonIds,
		disableEnergyRecoveryBonus:
			analysisOptions?.disableEnergyRecoveryBonus === true,
	};
	const strengthParameter =
		input.strengthParameter ??
		buildStrengthParameterFromTimelineBonusSettings(bonusSettings);
	const resolvePokemonName =
		input.resolvePokemonName ?? resolveDefaultPokemonName;
	// 表示名・フォームは試行中に変わらないため、ポケモンごとに1回だけ解決する
	const pokemonNameMap = new Map<number, string>();
	const pokemonIdFormMap = new Map<number, number>();
	const registerDisplayInfo = (pokemon: PokemonBoxItem): void => {
		if (pokemonNameMap.has(pokemon.id)) {
			return;
		}
		pokemonNameMap.set(pokemon.id, resolvePokemonName(pokemon));
		pokemonIdFormMap.set(pokemon.id, pokemon.iv.idForm);
	};
	const normalizedPokemonById = new Map<number, PokemonBoxItem>();
	const getSimulationPokemon = (pokemon: PokemonBoxItem): PokemonBoxItem => {
		const cached = normalizedPokemonById.get(pokemon.id);
		if (cached) {
			return cached;
		}
		const normalized = normalizeTimelinePokemon(pokemon);
		normalizedPokemonById.set(pokemon.id, normalized);
		return normalized;
	};
	const normalizedTeam = team.map((pokemon) =>
		pokemon ? getSimulationPokemon(pokemon) : null,
	);

	// 1. 有効なポケモンのみ抽出
	const validTeam: PokemonBoxItem[] = normalizedTeam.filter(
		(p): p is PokemonBoxItem => p !== null,
	);
	const activeTeamAtStart = validTeam.filter(
		(pokemon) => !disabledPokemonIds.has(pokemon.id),
	);

	// 初期チームが空でも、入れ替えで途中から投入されるポケモンがいれば実行する
	if (
		(activeTeamAtStart.length === 0 && swaps.length === 0) ||
		timeSlots.length === 0
	) {
		return {
			result: {
				slotResults: new Map(),
				dailySummaries: [],
				teamSummary: {
					totalIngredients: [],
					totalBerryEP: 0,
					totalIngredientEP: 0,
					totalSkillEP: 0,
					totalBerryZoneEP: 0,
					grandTotalEP: 0,
					totalPresentCandyCount: 0,
					totalCookingPotCapacityIncrease: 0,
					totalTastyChanceIncreasePercent: 0,
					totalDreamShardCount: 0,
				},
			},
			simulationDays: 0,
			dayNonCookingEP: [],
			dayIngredientEP: [],
			expandedSlots: [],
		};
	}

	const normalizedResearchSettings = normalizeResearchRewardSettings(
		config.researchRewardSettings,
	);
	const bonusContextByPokemonId = new Map<number, PokemonBonusContext>();
	const getPokemonBonusContext = (
		pokemon: PokemonBoxItem,
	): PokemonBonusContext => {
		const cached = bonusContextByPokemonId.get(pokemon.id);
		if (cached) {
			return cached;
		}
		const built = buildPokemonBonusContext(
			pokemon,
			bonusSettings,
			strengthParameter,
			normalizedResearchSettings.skillDreamShardMultiplier,
		);
		bonusContextByPokemonId.set(pokemon.id, built);
		return built;
	};

	// 2. 時間帯を日数分展開（AM 4:00 基準 + 就寝スロット終端複製）
	// 日曜の最後の食事は就寝スロットへ移る（展開後の hasMeal に反映済み）
	const startDayOfWeek = resolveStartDayOfWeek(
		config.simulationDays,
		config.startDayOfWeek,
	);
	const startTimeMinutes = normalizeStartTimeMinutes(config.startTimeMinutes);
	const expandedTimeline = buildExpandedTimeline(
		timeSlots,
		config.simulationDays,
		startDayOfWeek,
		startTimeMinutes,
	);
	const expandedSlots = expandedTimeline.expandedSlots;

	// 3. ポケモンごとの最終げんきを追跡（入れ替え時の引き継ぎ用）
	const pokemonLastEnergy = new Map<number, number>();

	// 4. swaps を dayIndex + slotId でグループ化
	const swapsBySlot = new Map<string, PokemonSwap[]>();
	swaps.forEach((swap) => {
		const dayIndex = typeof swap.dayIndex === "number" ? swap.dayIndex : 0;
		const key = `${dayIndex}:${swap.slotId}`;
		const list = swapsBySlot.get(key) || [];
		list.push(swap);
		swapsBySlot.set(key, list);
	});
	const swapCellKeySet = new Set<string>();
	swaps.forEach((swap) => {
		const dayIndex = typeof swap.dayIndex === "number" ? swap.dayIndex : 0;
		swapCellKeySet.add(
			toTimelineCellKey(dayIndex, swap.slotId, swap.teamSlotIndex),
		);
	});
	const activeNoCollectCellKeySet = new Set<string>();
	noCollectCells.forEach((cell) => {
		const key = toTimelineCellKey(
			cell.dayIndex,
			cell.slotId,
			cell.teamSlotIndex,
		);
		if (!swapCellKeySet.has(key)) {
			activeNoCollectCellKeySet.add(key);
		}
	});

	// 5. 現在のチームを追跡（入れ替えで変化する）
	const currentTeam: (PokemonBoxItem | null)[] = [...normalizedTeam];

	// 6. 各ポケモンの状態を初期化（Map に変更）
	const pokemonStates = new Map<number, PokemonState>();
	validTeam.forEach((pokemon, index) => {
		pokemonStates.set(pokemon.id, {
			pokemon,
			slotIndex: normalizedTeam.indexOf(pokemon),
			currentEnergy: config.initialEnergy,
			random: new SeededRandom(
				perPokemonRandomStreams
					? createPokemonRandomSeed(config.seed, pokemon.id)
					: config.seed + index,
			),
			sleepStartTime: null,
			usedSleepScore: 0,
			// 新規追加
			skillStock: 0,
			inventoryCount: 0,
			carriedBerryCount: 0,
			carriedHugeMagoBerryCount: 0,
			carriedHelpIngredients: new Map<IngredientName, number>(),
			carriedSkillIngredients: new Map<IngredientName, number>(),
			bankedTimeSeconds: 0,
			helpsSinceLastSkill: 0,
			maxSkillStock: getMaxSkillStock(pokemon.iv.pokemon.specialty),
			maxInventory: pokemon.iv.carryLimit,
			stockpileCount: 0,
			berryBurstDisguiseLocked: false,
		});
	});

	// 7. 結果を格納するマップ
	const slotResults = new Map<string, TimeSlotResult[]>();
	const pokemonResults = new Map<number, TimeSlotResult[]>(); // pokemonId -> results
	const simulationDays = Math.max(1, expandedTimeline.slotsByDay.length);
	const dayNonCookingEP = Array.from({ length: simulationDays }, () => 0);
	const dayIngredientEP = Array.from({ length: simulationDays }, () => 0);

	// 7.5. 「きのみゾーン」の展開状態（フィールド単位の状態のため、チーム全体で共有する）
	// フィールド移動でリセットされるため、シミュレーション開始時点は未展開とする。
	// 上がった分のEPは、増加率への寄与に応じてゾーンを展開したポケモンへ付け替える。
	let berryZoneState: BerryZoneState = INITIAL_BERRY_ZONE_STATE;
	const berryZoneEPByPokemonId = new Map<number, number>();

	// その夜に就寝した編成（リサーチのボーナス判定用）。
	// 就寝スロットの入れ替え適用後のチームを日ごとに記録する。
	const sleepMembersByDay: (PokemonBoxItem[] | null)[] = Array.from(
		{ length: simulationDays },
		() => null,
	);
	const recordSleepMembers = (expandedSlot: ExpandedTimelineSlot): void => {
		// 初日先頭の就寝スロット（前夜の就寝）は対象外。就寝で終わる日の
		// 末尾の就寝スロットだけを「その夜の編成」として記録する。
		if (
			getDisplayLabel(expandedSlot.slot) === "sleep" &&
			expandedSlot.slotIndexInDay > 0 &&
			expandedSlot.dayIndex >= 0 &&
			expandedSlot.dayIndex < simulationDays
		) {
			sleepMembersByDay[expandedSlot.dayIndex] = currentTeam.filter(
				(pokemon): pokemon is PokemonBoxItem => pokemon !== null,
			);
		}
	};

	// 時間帯の入れ替えを適用する（その時間帯の計算後に移動する前提）
	const applySwapsAtSlot = (
		expandedSlot: ExpandedTimelineSlot,
		seedIndex: number,
	): void => {
		const slot = expandedSlot.slot;
		const slotSwaps =
			swapsBySlot.get(
				`${expandedSlot.dayIndex}:${expandedSlot.originalSlotId}`,
			) || [];
		for (const swap of slotSwaps) {
			const oldPokemon = currentTeam[swap.teamSlotIndex];

			// 古いポケモンの最終げんきを記録
			if (oldPokemon) {
				const oldState = pokemonStates.get(oldPokemon.id);
				if (oldState) {
					pokemonLastEnergy.set(oldPokemon.id, oldState.currentEnergy);
				}
			}

			// Handle "none" swap: remove Pokemon from slot
			if (swap.newPokemonId === SWAP_NONE_POKEMON_ID) {
				currentTeam[swap.teamSlotIndex] = null;
				continue;
			}

			// 新しいポケモンを取得
			const newPokemon = box?.items.find(
				(item: PokemonBoxItem) => item.id === swap.newPokemonId,
			);
			if (!newPokemon) continue; // ボックスにない場合はスキップ

			const simulationPokemon = getSimulationPokemon(newPokemon);
			currentTeam[swap.teamSlotIndex] = simulationPokemon;

			// 新ポケモンの初期げんきを決定
			let startEnergy: number;
			if (pokemonLastEnergy.has(simulationPokemon.id)) {
				// 2回目以降: 前回の最終げんきを引き継ぐ
				const previousEnergy = pokemonLastEnergy.get(simulationPokemon.id);
				if (previousEnergy === undefined) {
					throw new Error("Missing persisted energy for swapped pokemon");
				}
				startEnergy = previousEnergy;
			} else {
				// 初回: swap.initialEnergy を使用
				startEnergy = swap.initialEnergy;
			}

			// 新しいシード値で乱数を初期化。
			// ポケモンごとの乱数列を使うときは、以前の登場時の続きから使う
			const previousState = pokemonStates.get(simulationPokemon.id);
			const swapRandom = perPokemonRandomStreams
				? (previousState?.random ??
					new SeededRandom(
						createPokemonRandomSeed(config.seed, simulationPokemon.id),
					))
				: new SeededRandom(config.seed + swap.teamSlotIndex + seedIndex * 100);

			const newState: PokemonState = {
				pokemon: simulationPokemon,
				slotIndex: swap.teamSlotIndex,
				currentEnergy: startEnergy,
				random: swapRandom,
				sleepStartTime: null,
				usedSleepScore: 0,
				skillStock: 0,
				inventoryCount: 0,
				carriedBerryCount: 0,
				carriedHugeMagoBerryCount: 0,
				carriedHelpIngredients: new Map<IngredientName, number>(),
				carriedSkillIngredients: new Map<IngredientName, number>(),
				bankedTimeSeconds: 0,
				// 入れ替えで投入されたポケモンの天井カウンタは0から
				helpsSinceLastSkill: 0,
				maxSkillStock: getMaxSkillStock(simulationPokemon.iv.pokemon.specialty),
				maxInventory: simulationPokemon.iv.carryLimit,
				stockpileCount: 0,
				berryBurstDisguiseLocked: false,
			};

			// もし現在が就寝スロットなら、新しいポケモンも就寝状態にする
			if (getDisplayLabel(slot) === "sleep") {
				newState.sleepStartTime = slot.time;
			}

			pokemonStates.set(simulationPokemon.id, newState);
		}
		recordSleepMembers(expandedSlot);
	};

	// 開始時刻より前の時間帯は活動・料理を行わないが、その入れ替えは
	// 開始時点の編成として反映する（自動シミュのスケジュールや、途中開始前に
	// 組んだ詳細シミュの編成をそのまま使えるようにするため）。
	// げんきは初期げんき・入れ替え時げんきを開始時点の値として使う。
	if (startTimeMinutes !== null) {
		expandedTimeline.skippedFirstDaySlots.forEach((skippedSlot, index) => {
			applySwapsAtSlot(skippedSlot, -(index + 1));
		});
		// 開始時点で就寝中（起床前、または就寝後）なら、起床回復が
		// 就寝時刻からの睡眠時間で計算されるよう睡眠開始を記録する。
		const sleepSlot = timeSlots.find(
			(slot) => getDisplayLabel(slot) === "sleep",
		);
		const wakeSlot = timeSlots.find((slot) => getDisplayLabel(slot) === "wake");
		if (sleepSlot && wakeSlot) {
			const startPosition = dayCyclePositionMinutes(startTimeMinutes);
			const sleepPosition = dayCyclePositionMinutes(parseTime(sleepSlot.time));
			const wakePosition = dayCyclePositionMinutes(parseTime(wakeSlot.time));
			if (startPosition <= wakePosition || startPosition > sleepPosition) {
				pokemonStates.forEach((state) => {
					state.sleepStartTime = sleepSlot.time;
				});
			}
		}
	}

	// 8. 時間帯ループ
	let activeDayIndex = -1;
	for (let i = 0; i < expandedSlots.length; i++) {
		const expandedSlot = expandedSlots[i];
		const slot = expandedSlot.slot;
		const prevSlot = i > 0 ? expandedSlots[i - 1].slot : null;

		if (expandedSlot.dayIndex !== activeDayIndex) {
			activeDayIndex = expandedSlot.dayIndex;
			pokemonStates.forEach((state) => {
				state.usedSleepScore = 0;
			});
		}

		// 8.1. この時間帯の入れ替えを適用

		// 経過時間計算。開始時刻が指定されているときは、最初の時間帯の
		// 経過時間を開始時刻から数える（開始前の活動は含めない）。
		const durationMinutes = prevSlot
			? calculateDuration(prevSlot.time, slot.time)
			: startTimeMinutes !== null
				? calculateDuration(formatTime(startTimeMinutes), slot.time)
				: 0; // 最初のスロット（就寝開始）は duration=0

		// フラグ判定
		const daySlots = expandedTimeline.slotsByDay[expandedSlot.dayIndex];
		const isSleeping = isSleepingSlot(
			slot,
			daySlots,
			expandedSlot.slotIndexInDay === 0,
		);
		const isMealSlot =
			slot.hasMeal !== undefined
				? slot.hasMeal
				: MEAL_LABELS.includes(getDisplayLabel(slot));

		// 8.2. 現在のチームからHelping Bonus保持数をカウント
		const currentTargetableTeamBase: PokemonBoxItem[] = currentTeam.filter(
			(p): p is PokemonBoxItem => p !== null,
		);
		const currentTargetableTeam = keepDisabledPokemonTargetable
			? currentTargetableTeamBase
			: currentTargetableTeamBase.filter(
					(pokemon) => !disabledPokemonIds.has(pokemon.id),
				);
		const currentActiveTeam = currentTargetableTeam.filter(
			(pokemon) => !disabledPokemonIds.has(pokemon.id),
		);
		const activeTeamMemberIds = new Set<number>(
			currentActiveTeam.map((pokemon) => pokemon.id),
		);
		const teamHelpingBonusCount = analysisOptions?.disableHelpingBonus
			? 0
			: getTeamHelpingBonusCount(currentActiveTeam);
		const teamSkillBonusByPokemonId = new Map<
			number,
			PokemonSkillBonusContext
		>();
		currentTargetableTeam.forEach((pokemon) => {
			teamSkillBonusByPokemonId.set(
				pokemon.id,
				getPokemonBonusContext(pokemon).skill,
			);
		});
		// この時間帯に回収するきのみへ適用するきのみゾーン。
		// 発動による増加は次の時間帯から反映する。
		const berryZoneStateAtSlotStart = berryZoneState;
		const berryZoneRatePercentAtSlotStart =
			berryZoneStateAtSlotStart.ratePercent;
		const teamSkillBonusContext: TeamSkillBonusContext = {
			fieldBonus: bonusSettings.fieldBonus,
			byPokemonId: teamSkillBonusByPokemonId,
			berryZoneRatePercent: berryZoneRatePercentAtSlotStart,
		};

		// 睡眠開始を追跡
		if (getDisplayLabel(slot) === "sleep") {
			// 非編成ポケモンの起床回復計算にも使うため、既知の全ポケモンで睡眠開始時刻を更新
			pokemonStates.forEach((state) => {
				state.sleepStartTime = slot.time;
			});
			for (const pokemon of currentActiveTeam) {
				const state = pokemonStates.get(pokemon.id);
				if (state) {
					state.berryBurstDisguiseLocked = false;
				}
			}
		}

		// 非編成ポケモンは、起床ごとに通常起床回復量の 1/20 だけ自然回復させる
		if (getDisplayLabel(slot) === "wake") {
			const currentAssignedTeamMemberIds = new Set<number>(
				currentTargetableTeamBase.map((pokemon) => pokemon.id),
			);

			pokemonStates.forEach((state) => {
				if (currentAssignedTeamMemberIds.has(state.pokemon.id)) {
					return;
				}
				if (!state.sleepStartTime) {
					return;
				}

				const sleepMinutes = calculateDuration(state.sleepStartTime, slot.time);
				const passiveWakeInput: WakeRecoveryInput = {
					sleepMinutes,
					recoveryFactor: state.pokemon.iv.nature.energyRecoveryFactor,
					hasEnergyRecoveryBonus: hasEnergyRecoveryBonus(
						state.pokemon,
						energyRecoveryOptions,
					),
					teamErbCount: 0,
					usedSleepScore: state.usedSleepScore,
				};
				const passiveWakeOutput = calculateWakeRecovery(passiveWakeInput);
				state.usedSleepScore += passiveWakeOutput.sleepScoreUsed;
				state.sleepStartTime = null;

				if (state.currentEnergy < ENERGY_MAX_NORMAL) {
					const passiveRecovery =
						passiveWakeOutput.recoveredEnergy / INACTIVE_WAKE_RECOVERY_DIVISOR;
					state.currentEnergy = Math.min(
						state.currentEnergy + passiveRecovery,
						ENERGY_MAX_NORMAL,
					);
					pokemonLastEnergy.set(state.pokemon.id, state.currentEnergy);
				}
			});
		}

		// Phase 1: 各ポケモンのおてつだい計算
		const helpOutputs: {
			state: PokemonState;
			helpOutput: ReturnType<typeof calculateHelp>;
		}[] = [];

		// 現在のチームに存在するポケモンのみ処理
		for (const pokemon of currentActiveTeam) {
			const state = pokemonStates.get(pokemon.id);
			if (!state) continue;

			const helpInput: HelpInput = {
				pokemon: state.pokemon,
				durationMinutes,
				startEnergy: state.currentEnergy,
				isSleeping,
				random: state.random,
				teamHelpingBonusCount,
				// 新規追加
				currentSkillStock: state.skillStock,
				maxSkillStock: state.maxSkillStock,
				currentInventory: state.inventoryCount,
				maxInventory: state.maxInventory,
				bankedTimeSeconds: state.bankedTimeSeconds,
				pityProcEnabled: config.pityProc,
				helpsSinceLastSkill: state.helpsSinceLastSkill,
				bonusContext: getPokemonBonusContext(state.pokemon).help,
			};

			const helpOutput = calculateHelp(helpInput);
			helpOutputs.push({ state, helpOutput });
		}

		// Phase 1.5: 時間経過減少 → 起床回復 → 食事回復（正しい順序）
		const wakeAndMealRecoveryMap = new Map<
			number,
			{
				energyAfterDecayWakeMeal: number;
				energyDecay: number;
				wakeRecoveryRaw: number;
				actualWakeRecovery: number;
				mealRecovery: number;
				selfHasErb: boolean;
			}
		>();

		for (const { state } of helpOutputs) {
			// Step 1: 時間経過による減少（最初に適用）
			const energyDecay = Math.round(durationMinutes * 0.1 * 10) / 10; // 1分あたり0.1減少
			let currentEnergy = Math.max(state.currentEnergy - energyDecay, 0);

			let wakeRecoveryRaw = 0;
			let actualWakeRecovery = 0;
			let mealRecovery = 0;
			let selfHasErb = false;

			// Step 2: 起床回復（減少後のげんきに適用）
			if (getDisplayLabel(slot) === "wake" && state.sleepStartTime) {
				const sleepMinutes = calculateDuration(state.sleepStartTime, slot.time);
				selfHasErb = hasEnergyRecoveryBonus(
					state.pokemon,
					energyRecoveryOptions,
				);
				const teamErbCount = getTeamEnergyRecoveryBonusCount(
					currentActiveTeam,
					energyRecoveryOptions,
				);
				const otherErbCount = selfHasErb ? teamErbCount - 1 : teamErbCount;

				const wakeInput: WakeRecoveryInput = {
					sleepMinutes,
					recoveryFactor: state.pokemon.iv.nature.energyRecoveryFactor,
					hasEnergyRecoveryBonus: selfHasErb,
					teamErbCount: otherErbCount,
					usedSleepScore: state.usedSleepScore,
				};

				const wakeOutput = calculateWakeRecovery(wakeInput);
				wakeRecoveryRaw = wakeOutput.recoveredEnergy;
				state.usedSleepScore += wakeOutput.sleepScoreUsed;
				state.sleepStartTime = null;

				// 起床回復を適用（上限100/105）
				const wakeMaxEnergy = selfHasErb ? ERB_MAX_ENERGY : ENERGY_MAX_NORMAL;
				const energyBeforeWake = currentEnergy;
				currentEnergy = Math.min(
					currentEnergy + wakeRecoveryRaw,
					wakeMaxEnergy,
				);
				actualWakeRecovery = currentEnergy - energyBeforeWake;
			}

			// Step 3: 食事回復（減少+起床後のげんきに適用）
			if (isMealSlot) {
				const getMealRecovery = (energy: number): number => {
					if (energy > 80) return 1;
					if (energy > 60) return 2;
					if (energy > 40) return 3;
					if (energy > 20) return 4;
					return 5;
				};
				mealRecovery = getMealRecovery(currentEnergy);
				currentEnergy = Math.min(
					currentEnergy + mealRecovery,
					ENERGY_MAX_NORMAL,
				);
			}

			wakeAndMealRecoveryMap.set(state.pokemon.id, {
				energyAfterDecayWakeMeal: currentEnergy,
				energyDecay,
				wakeRecoveryRaw,
				actualWakeRecovery,
				mealRecovery,
				selfHasErb,
			});
		}

		// Phase 1.6: スキル効果処理（時間減少→起床→食事回復後のげんきで実行）
		const skillResults = new Map<number, SkillEffectResult>();
		let totalTeamSkillRecovery = 0;
		const moonlightReceivedMap = new Map<number, number>(); // pokemonId -> total moonlight received
		const energizingCheerReceivedMap = new Map<number, number>(); // pokemonId -> total energizing cheer received
		const additionalRecoveryReceivedMap = new Map<number, number>(); // pokemonId -> total additional recovery (nuzzle triggered)
		const cookingMinusReceivedMap = new Map<number, number>(); // pokemonId -> total cooking minus recovery
		const badDreamsReceivedMap = new Map<number, number>(); // pokemonId -> total bad dreams damage
		for (const member of currentTargetableTeam) {
			registerDisplayInfo(member);
		}

		for (let idx = 0; idx < helpOutputs.length; idx++) {
			const { state, helpOutput } = helpOutputs[idx];
			const wakeAndMealData = wakeAndMealRecoveryMap.get(state.pokemon.id);
			if (wakeAndMealData === undefined) {
				throw new Error("Missing wake and meal recovery data");
			}

			// テームメイト配列を構築（自分を除く）
			const teammates: PokemonBoxItem[] = currentTargetableTeam.filter(
				(member) => member.id !== state.pokemon.id,
			);

			// 時間減少→起床→食事回復後のげんきでスキル処理
			const skillResult = processSkillTriggers(
				state.pokemon,
				helpOutput.skillTriggerCount,
				wakeAndMealData.energyAfterDecayWakeMeal,
				state.random,
				teammates,
				state.stockpileCount,
				currentTargetableTeam,
				undefined,
				state.berryBurstDisguiseLocked,
				undefined,
				undefined,
				false,
				teamSkillBonusContext,
				{
					activeTeamMemberIds,
					targetableTeamMembers: currentTargetableTeam,
					disabledPokemonIds,
					suppressEnergyDelta: suppressEnergyDeltaSkillPokemonIds.has(
						state.pokemon.id,
					),
				},
			);

			skillResults.set(state.pokemon.id, skillResult);
			totalTeamSkillRecovery += skillResult.teamEnergyRecoveryPerMember;

			// Moonlightターゲット回復量を集計（pokemonId基準）
			skillResult.moonlightTargets.forEach((recovery, pokemonId) => {
				const current = moonlightReceivedMap.get(pokemonId) || 0;
				moonlightReceivedMap.set(pokemonId, current + recovery);
			});
			skillResult.energizingCheerTargets.forEach((recovery, pokemonId) => {
				const current = energizingCheerReceivedMap.get(pokemonId) || 0;
				energizingCheerReceivedMap.set(pokemonId, current + recovery);
			});
			skillResult.additionalRecoveryTargets.forEach((recovery, pokemonId) => {
				const current = additionalRecoveryReceivedMap.get(pokemonId) || 0;
				additionalRecoveryReceivedMap.set(pokemonId, current + recovery);
			});
			skillResult.cookingMinusTargets.forEach((recovery, pokemonId) => {
				const current = cookingMinusReceivedMap.get(pokemonId) || 0;
				cookingMinusReceivedMap.set(pokemonId, current + recovery);
			});

			if (skillResult.badDreamsDamagePerTarget > 0) {
				for (const targetPokemon of currentTargetableTeam) {
					if (targetPokemon.iv.pokemon.type === "dark") {
						continue;
					}
					const current = badDreamsReceivedMap.get(targetPokemon.id) || 0;
					badDreamsReceivedMap.set(
						targetPokemon.id,
						current + skillResult.badDreamsDamagePerTarget,
					);
				}
			}
		}

		// 「きのみゾーン」の増加率を反映（効果は次の時間帯から、上限あり）
		const berryZoneRateGainByPokemonId = new Map<number, number>();
		skillResults.forEach((skillResult, pokemonId) => {
			if (skillResult.berryZoneRateGainPercent > 0) {
				berryZoneRateGainByPokemonId.set(
					pokemonId,
					skillResult.berryZoneRateGainPercent,
				);
			}
		});
		berryZoneState = applyBerryZoneRateGains(
			berryZoneState,
			berryZoneRateGainByPokemonId,
		);

		// Phase 2: 各ポケモンのげんき更新と結果生成
		const slotResultsForThisSlot: TimeSlotResult[] = [];

		for (const { state, helpOutput } of helpOutputs) {
			const skillResult = skillResults.get(state.pokemon.id);
			const wakeAndMealData = wakeAndMealRecoveryMap.get(state.pokemon.id);
			if (skillResult === undefined || wakeAndMealData === undefined) {
				throw new Error("Missing per-pokemon simulation data");
			}
			const moonlightReceived = moonlightReceivedMap.get(state.pokemon.id) || 0;
			const energizingCheerReceived =
				energizingCheerReceivedMap.get(state.pokemon.id) || 0;
			const additionalRecoveryReceived =
				additionalRecoveryReceivedMap.get(state.pokemon.id) || 0;
			const cookingMinusReceived =
				cookingMinusReceivedMap.get(state.pokemon.id) || 0;
			const badDreamsReceived = badDreamsReceivedMap.get(state.pokemon.id) || 0;

			// エネルギーフロー（正しい順序）:
			// 1. state.currentEnergy (開始時)
			// 2. - time decay → floor at 0 (Phase 1.5で実行済み)
			// 3. + wake recovery → cap at 100/105 (Phase 1.5で実行済み)
			// 4. + meal recovery → cap at 100 (Phase 1.5で実行済み)
			// 5. + self skill recovery → cap at 150 (Phase 1.6で実行済み、skillResult.energyAfterSelfRecovery)
			// 6. + team skill recovery + moonlight + energizing cheer → cap at 150

			// 現在のげんき = 自己スキル回復後のげんき
			let currentEnergy = skillResult.energyAfterSelfRecovery;

			// チームスキル回復 + Moonlight受信を適用（上限150）
			const teamRecovery =
				totalTeamSkillRecovery +
				moonlightReceived +
				energizingCheerReceived +
				additionalRecoveryReceived +
				cookingMinusReceived;
			const energyBeforeTeamSkill = currentEnergy;
			if (teamRecovery > 0) {
				currentEnergy = Math.min(currentEnergy + teamRecovery, MAX_ENERGY);
			}
			const actualTeamSkillRecovery = currentEnergy - energyBeforeTeamSkill;

			// Bad Dreams減少を適用（下限0）
			const energyBeforeBadDreams = currentEnergy;
			if (badDreamsReceived > 0) {
				currentEnergy = Math.max(currentEnergy - badDreamsReceived, 0);
			}
			const actualBadDreamsDamage = energyBeforeBadDreams - currentEnergy;

			// 最終げんき（既に0以上が保証されている）
			const finalEnergy = currentEnergy;

			const slotCellKey = toTimelineCellKey(
				expandedSlot.dayIndex,
				expandedSlot.originalSlotId,
				state.slotIndex,
			);
			const isNoCollectEnabled = activeNoCollectCellKeySet.has(slotCellKey);
			const skillIngredientsFromSkill = skillResult.skillIngredients ?? [];

			state.carriedBerryCount += helpOutput.berryCount;
			state.carriedHugeMagoBerryCount += helpOutput.hugeMagoBerryCount;
			addIngredientResultsToMap(
				state.carriedHelpIngredients,
				helpOutput.ingredients,
			);
			addIngredientResultsToMap(
				state.carriedSkillIngredients,
				skillIngredientsFromSkill,
			);
			state.inventoryCount =
				helpOutput.newInventory +
				sumIngredientCounts(skillIngredientsFromSkill);

			const helpBonusContext = getPokemonBonusContext(state.pokemon).help;
			const effectiveMaxInventory = getEffectiveMaxInventory(
				state.maxInventory,
				helpBonusContext.carryLimitAdd ?? helpBonusContext.carryLimitBonus ?? 0,
				helpBonusContext.carryLimitMultiplier ?? 1,
				helpBonusContext.isGoodCampTicketSet,
			);

			let collectedBerryCount = 0;
			let collectedHugeMagoBerryCount = 0;
			let collectedHelpIngredients: { name: IngredientName; count: number }[] =
				[];
			let collectedSkillIngredients: { name: IngredientName; count: number }[] =
				[];

			if (isNoCollectEnabled) {
				const overflowInventoryCount = Math.max(
					0,
					state.inventoryCount - effectiveMaxInventory,
				);
				collectedBerryCount = Math.min(
					overflowInventoryCount,
					state.carriedBerryCount,
				);
				if (collectedBerryCount > 0) {
					state.carriedBerryCount -= collectedBerryCount;
					state.inventoryCount -= collectedBerryCount;
				}
				// とてもおおきなマゴのみは「いつのまに育成」でカビゴンに渡せないため、
				// 所持数が溢れても回収されず、そのまま持ち越す。
			} else {
				collectedBerryCount = state.carriedBerryCount;
				collectedHugeMagoBerryCount = state.carriedHugeMagoBerryCount;
				collectedHelpIngredients = ingredientMapToResultArray(
					state.carriedHelpIngredients,
				);
				collectedSkillIngredients = ingredientMapToResultArray(
					state.carriedSkillIngredients,
				);
				state.carriedBerryCount = 0;
				state.carriedHugeMagoBerryCount = 0;
				state.carriedHelpIngredients.clear();
				state.carriedSkillIngredients.clear();
				state.inventoryCount = 0;
			}

			const pokemonBonusContext = getPokemonBonusContext(state.pokemon);
			const hugeMagoBerryEP = calculateHugeMagoBerryEP(
				state.pokemon.iv.level,
				collectedHugeMagoBerryCount,
				applyBerryZoneMultiplier(
					pokemonBonusContext.hugeMagoBerry,
					getBerryZoneMultiplierForType(
						HUGE_MAGO_BERRY_TYPE,
						berryZoneRatePercentAtSlotStart,
					),
				),
			);
			const ownBerryZoneMultiplier = getBerryZoneMultiplierForType(
				state.pokemon.iv.pokemon.type,
				berryZoneRatePercentAtSlotStart,
			);
			const slotBerryEPWithZone = calculateBerryEP(
				state.pokemon,
				collectedBerryCount,
				applyBerryZoneMultiplier(
					pokemonBonusContext.dailySummary,
					ownBerryZoneMultiplier,
				),
			);
			// 日別の非料理EP（きのみ + とてもおおきなマゴのみ + スキル、きのみゾーン込み）と食材EPを記録
			if (
				expandedSlot.dayIndex >= 0 &&
				expandedSlot.dayIndex < simulationDays
			) {
				dayNonCookingEP[expandedSlot.dayIndex] +=
					slotBerryEPWithZone + hugeMagoBerryEP + skillResult.directEP;
				if (
					collectedHelpIngredients.length > 0 ||
					collectedSkillIngredients.length > 0
				) {
					dayIngredientEP[expandedSlot.dayIndex] += calculateIngredientEP(
						[...collectedHelpIngredients, ...collectedSkillIngredients],
						pokemonBonusContext.dailySummary,
					);
				}
			}
			// きのみゾーンで上がった分（ゾーンを展開したポケモンへ付け替える）
			const berryZoneBerryBonusEP =
				berryZoneRatePercentAtSlotStart > 0
					? slotBerryEPWithZone -
						calculateBerryEP(
							state.pokemon,
							collectedBerryCount,
							pokemonBonusContext.dailySummary,
						) +
						hugeMagoBerryEP -
						calculateHugeMagoBerryEP(
							state.pokemon.iv.level,
							collectedHugeMagoBerryCount,
							pokemonBonusContext.hugeMagoBerry,
						)
					: 0;

			// TimeSlotResult を生成
			const result: TimeSlotResult = {
				slotId: slot.id,
				pokemonId: state.pokemon.id,
				teamIndex: state.slotIndex,
				durationMinutes,
				isSleeping,
				helpCount: helpOutput.helpCount,
				skillTriggerCount: helpOutput.skillTriggerCount,
				berryCount: collectedBerryCount,
				hugeMagoBerryCount: collectedHugeMagoBerryCount,
				hugeMagoBerryEP,
				ingredients: collectedHelpIngredients,
				skillIngredients: collectedSkillIngredients,
				energyStart: state.currentEnergy, // 開始時のげんき（時間減少前）
				energyEnd: finalEnergy,
				mealRecovery: wakeAndMealData.mealRecovery,
				skillRecovery: actualTeamSkillRecovery, // チームスキル回復の実適用量
				wakeRecovery: wakeAndMealData.actualWakeRecovery,
				energyDecay: wakeAndMealData.energyDecay, // Phase 1.5で計算済みの値を使用
				// 新規追加
				skillOverflowCount: helpOutput.skillOverflowCount,
				overflowIngredients: helpOutput.overflowIngredients,
				selfSkillRecovery: skillResult.selfEnergyRecovery,
				directSkillEP: skillResult.directEP,
				moonlightGivenRecovery: Array.from(
					skillResult.moonlightTargets.values(),
				).reduce((sum, v) => sum + v, 0),
				moonlightEvents: Array.from(skillResult.moonlightTargets.entries()).map(
					([targetPokemonId, recovery]) => ({
						targetPokemonId,
						targetPokemonName:
							pokemonNameMap.get(targetPokemonId) ?? String(targetPokemonId),
						targetPokemonIdForm: pokemonIdFormMap.get(targetPokemonId),
						recovery,
					}),
				),
				moonlightReceivedRecovery: moonlightReceived,
				energizingCheerGivenRecovery: Array.from(
					skillResult.energizingCheerTargets.values(),
				).reduce((sum, v) => sum + v, 0),
				energizingCheerReceivedRecovery: energizingCheerReceived,
				energizingCheerEvents: skillResult.energizingCheerEvents.map(
					(event) => ({
						targetPokemonId: event.targetPokemonId,
						targetPokemonName:
							pokemonNameMap.get(event.targetPokemonId) ??
							String(event.targetPokemonId),
						targetPokemonIdForm: pokemonIdFormMap.get(event.targetPokemonId),
						recovery: event.recovery,
						source: event.source,
					}),
				),
				nuzzleTriggeredSkillEvents: skillResult.nuzzleTriggeredSkillEvents.map(
					(event) => ({
						targetPokemonId: event.targetPokemonId,
						targetPokemonName:
							pokemonNameMap.get(event.targetPokemonId) ??
							String(event.targetPokemonId),
						triggeredSkillName: event.triggeredSkillName,
					}),
				),
				proxySkillEvents: skillResult.proxySkillEvents.map((event) => ({
					source: event.source,
					triggeredSkillName: event.triggeredSkillName,
					resolvedSkillName: event.resolvedSkillName,
					resolvedSkillLevel: event.resolvedSkillLevel,
					copiedFromPokemonId: event.copiedFromPokemonId,
					copiedFromPokemonName:
						event.copiedFromPokemonId !== undefined
							? (pokemonNameMap.get(event.copiedFromPokemonId) ??
								String(event.copiedFromPokemonId))
							: undefined,
					selfEnergyRecovery: event.selfEnergyRecovery,
					teamEnergyRecoveryPerMember: event.teamEnergyRecoveryPerMember,
					teamEnergyRecoveryTargetCount: event.teamEnergyRecoveryTargetCount,
					directEP: event.directEP,
					skillIngredients: event.skillIngredients,
					presentCandyCount: event.presentCandyCount,
					berryJuiceCount: event.berryJuiceCount,
					supportSkillBerryEP: event.supportSkillBerryEP,
					cookingPotCapacityIncrease: event.cookingPotCapacityIncrease,
					tastyChanceIncreasePercent: event.tastyChanceIncreasePercent,
					dreamShardCount: event.dreamShardCount,
					stockpileStoreCount: event.stockpileStoreCount,
					stockpileCountAtStore: event.stockpileCountAtStore,
					stockpileSpitCount: event.stockpileSpitCount,
					stockpileCountAtSpit: event.stockpileCountAtSpit,
					badDreamsHitCount: event.badDreamsHitCount,
					berryBurstGreatSuccessCount: event.berryBurstGreatSuccessCount,
					ingredientDrawGreatSuccessCount:
						event.ingredientDrawGreatSuccessCount,
				})),
				presentCandyCount: skillResult.presentCandyCount,
				berryJuiceCount: skillResult.berryJuiceCount,
				supportSkillBerryCount: skillResult.supportSkillBerryCount,
				supportSkillBerryEP: skillResult.supportSkillBerryEP,
				supportHelpEvents: skillResult.supportHelpEvents.map((event) => ({
					source: event.source,
					targetPokemonId: event.targetPokemonId,
					targetPokemonName:
						pokemonNameMap.get(event.targetPokemonId) ??
						String(event.targetPokemonId),
					targetPokemonIdForm: pokemonIdFormMap.get(event.targetPokemonId),
					helpCount: event.helpCount,
					berryCount: event.berryCount,
					berryEP: event.berryEP,
					ingredients: event.ingredients,
				})),
				cookingPotCapacityIncrease: skillResult.cookingPotCapacityIncrease,
				tastyChanceIncreasePercent: skillResult.tastyChanceIncreasePercent,
				dreamShardCount: skillResult.dreamShardCount,
				ingredientDrawGreatSuccessCount:
					skillResult.ingredientDrawGreatSuccessCount,
				cookingMinusEvents: skillResult.cookingMinusEvents.map((event) => ({
					targetPokemonId: event.targetPokemonId,
					targetPokemonName:
						pokemonNameMap.get(event.targetPokemonId) ??
						String(event.targetPokemonId),
					targetPokemonIdForm: pokemonIdFormMap.get(event.targetPokemonId),
					recovery: event.recovery,
				})),
				berryBurstGreatSuccessCount: skillResult.berryBurstGreatSuccessCount,
				teamEnergyRecoveryGivenPerMember:
					skillResult.teamEnergyRecoveryPerMember,
				teamEnergyRecoveryGivenTargetCount:
					skillResult.teamEnergyRecoveryPerMember > 0
						? currentTargetableTeam.length
						: 0,
				stockpileStoreCount: skillResult.stockpileStoreCount,
				stockpileCountAtStore: skillResult.stockpileCountAtStore,
				stockpileSpitCount: skillResult.stockpileSpitCount,
				stockpileCountAtSpit: skillResult.stockpileCountAtSpit,
				stockpileCountAfter: skillResult.stockpileCountAfter,
				badDreamsHitCount: skillResult.badDreamsHitCount,
				badDreamsTotalDamageGiven: skillResult.badDreamsTotalDamage,
				badDreamsDamageTaken: actualBadDreamsDamage,
				berryZoneRatePercent: berryZoneRatePercentAtSlotStart,
				berryZoneMultiplier: ownBerryZoneMultiplier,
				berryZoneBerryBonusEP,
				berryZoneSkillBonusEP: skillResult.berryZoneBonusEP,
			};

			slotResultsForThisSlot.push(result);

			// ポケモンごとの結果を追加
			const pokemonId = state.pokemon.id;
			if (!pokemonResults.has(pokemonId)) {
				pokemonResults.set(pokemonId, []);
			}
			pokemonResults.get(pokemonId)?.push(result);

			// 状態を最終値で更新
			state.currentEnergy = finalEnergy;
			// スキルストックは時間帯終了でリセット
			state.skillStock = 0; // スキルストックをリセット
			state.bankedTimeSeconds = helpOutput.newBankedTimeSeconds; // 持ち越し秒数を更新
			// 連続不発天井のカウンタはスロット・日をまたいで持ち越す
			state.helpsSinceLastSkill = helpOutput.newHelpsSinceLastSkill;
			state.stockpileCount = skillResult.stockpileCountAfter;
			state.berryBurstDisguiseLocked =
				skillResult.berryBurstDisguiseLockedAfter;
		}

		// きのみゾーンで上がった分を、この時間帯のゾーンを展開したポケモンへ付け替える
		let slotBerryZoneBonusEP = 0;
		for (const result of slotResultsForThisSlot) {
			slotBerryZoneBonusEP +=
				(result.berryZoneBerryBonusEP ?? 0) +
				(result.berryZoneSkillBonusEP ?? 0);
		}
		distributeBerryZoneBonusEP(
			slotBerryZoneBonusEP,
			berryZoneStateAtSlotStart.contributionByPokemonId,
		).forEach((bonusEP, pokemonId) => {
			berryZoneEPByPokemonId.set(
				pokemonId,
				(berryZoneEPByPokemonId.get(pokemonId) ?? 0) + bonusEP,
			);
		});

		// 8.1. この時間帯の入れ替えを適用 (計算後に移動)
		applySwapsAtSlot(expandedSlot, i);

		slotResults.set(slot.id, slotResultsForThisSlot);
	}

	// 8.5. 料理シミュレーション（有効な場合）
	let cookingResult: CookingSimulationResult | undefined;
	if (input.cookingSettings?.enabled) {
		cookingResult = runCookingPostProcess(
			expandedSlots,
			slotResults,
			input.cookingSettings,
			bonusSettings,
			config.seed,
			startDayOfWeek,
		);
	}

	// 9. 一日合計を計算（結果が存在するポケモンのみ）
	const dailySummaries: DailySummary[] = [];
	pokemonResults.forEach((results, pokemonId) => {
		const state = pokemonStates.get(pokemonId);
		if (state && results.length > 0) {
			dailySummaries.push(
				calculateDailySummary(
					pokemonId,
					state.pokemon,
					results,
					getPokemonBonusContext(state.pokemon).dailySummary,
					berryZoneEPByPokemonId.get(pokemonId) ?? 0,
				),
			);
		}
	});

	// 9.5. 料理EPをDailySummaryに反映
	if (cookingResult) {
		for (const attribution of cookingResult.pokemonAttributions) {
			const summary = dailySummaries.find(
				(s) => s.pokemonId === attribution.pokemonId,
			);
			if (summary) {
				summary.cookingEP = Math.round(attribution.attributedCookingEP);
				// 料理シミュON時: totalEPにcookingEPを加算し、ingredientEPの代わりにする
				summary.totalEP =
					summary.berryEP +
					summary.cookingEP +
					summary.skillEP +
					(summary.berryZoneEP ?? 0);
			}
		}
	}

	// 10. チーム合計を計算
	const teamSummary = calculateTeamSummary(dailySummaries);

	// 10.5. 料理EPをTeamSummaryに反映
	if (cookingResult) {
		teamSummary.totalCookingEP = cookingResult.totalCookingEP;
		// 料理シミュON時: grandTotalEPを再計算
		teamSummary.grandTotalEP =
			teamSummary.totalBerryEP +
			cookingResult.totalCookingEP +
			teamSummary.totalSkillEP +
			(teamSummary.totalBerryZoneEP ?? 0);
	}

	// 10.6. 睡眠リサーチによるゆめのかけら・リサーチEXPおよびランクアップ報酬を集計
	const pokemonById = new Map<number, PokemonBoxItem>();
	pokemonStates.forEach((state, pokemonId) => {
		pokemonById.set(pokemonId, state.pokemon);
	});
	const dailyResearchInputs = buildDailyResearchInputsFromTimeline({
		expandedSlots,
		slotResults,
		pokemonById,
		simulationDays,
		dayNonCookingEP,
		dayIngredientEP,
		cookingResult,
		sleepMembersByDay,
	});
	const eventDreamShardBonus = resolveEventDreamShardBonus(bonusSettings);
	teamSummary.researchReward = calculateResearchRewardSummary({
		fieldIndex: bonusSettings.fieldIndex,
		isGoodCampTicketSet: bonusSettings.isGoodCampTicketSet,
		skillDreamShards: teamSummary.totalDreamShardCount,
		dailyInputs: dailyResearchInputs,
		settings: config.researchRewardSettings,
		eventResearchDreamShardMultiplier:
			eventDreamShardBonus.researchDreamShardMultiplier,
		initialSnorlaxEP: normalizeInitialSnorlaxEP(config.initialSnorlaxEP),
	});

	return {
		result: {
			slotResults,
			dailySummaries,
			teamSummary,
			cookingResult,
		},
		simulationDays,
		dayNonCookingEP,
		dayIngredientEP,
		expandedSlots,
	};
}

/**
 * 料理再計算時の評価指標セット（EP・ゆめのかけら・リサーチEXP）。
 */
export interface SimulationMetricsWithCooking {
	grandTotalEP: number;
	totalDreamShards: number;
	totalResearchExp: number;
}

/**
 * おてつだいシミュレーションの結果のスナップショット。
 * 料理は後処理（`runCookingPostProcess`）で、おてつだいのループは料理設定を読まない。
 * このスナップショットを固定して料理設定（初期食材など）だけを変えた合計 EP や
 * リサーチ報酬を何度でも再計算できる（初期食材の最適化で使う）。
 */
export interface HelpingSimulationSnapshot {
	expandedSlots: ExpandedTimelineSlot[];
	slotResults: Map<string, TimeSlotResult[]>;
	totalBerryEP: number;
	totalSkillEP: number;
	/** きのみゾーンで上がった分の EP 合計（ゾーンを展開したポケモンに付け替えた分） */
	totalBerryZoneEP: number;
	/** 料理なしの総合計 EP（きのみ + 食材 + スキル + きのみゾーン）。料理 OFF や空の結果のときに返す */
	grandTotalEPWithoutCooking: number;
	/** 料理なしの総ゆめのかけら（リサーチ + ランクアップ + スキル + カンスト変換） */
	totalDreamShardsWithoutCooking: number;
	/** 料理なしの総リサーチEXP */
	totalResearchExpWithoutCooking: number;
	/** スキル由来のゆめのかけら合計 */
	skillDreamShards: number;
	/** 日別の非料理EP（きのみ + スキル + きのみゾーン） */
	dayNonCookingEP: number[];
	/** 日別の食材EP（料理OFF時用） */
	dayIngredientEP: number[];
	/** 日別の睡眠スコアと就寝時サブスキル保有数 */
	dailySleepMeta: readonly {
		dayIndex: number;
		sleepScore: number;
		dreamShardBonusCount: number;
		researchExpBonusCount: number;
	}[];
	researchRewardSettings?: ResearchRewardSettings;
	/** 期間開始時点の累積カビゴンエナジー（EP）。料理再計算でも同じ起点を使う */
	initialSnorlaxEP: number;
	seed: number;
	startDayOfWeek: Weekday;
	bonusSettings: TimelineBonusSettings;
	/** runSimulation が早期 return した（料理も走らない）か */
	isEmpty: boolean;
}

/**
 * 料理を切ってシミュレーションし、料理の再計算に必要な結果を残す。
 */
export function runHelpingSimulation(
	input: SimulationInput,
): HelpingSimulationSnapshot {
	const cookingSettings = input.cookingSettings
		? { ...input.cookingSettings, enabled: false }
		: undefined;
	const core = runSimulationCore({ ...input, cookingSettings });
	const { result } = core;
	const startDayOfWeek = resolveStartDayOfWeek(
		input.config.simulationDays,
		input.config.startDayOfWeek,
	);
	const researchReward = result.teamSummary.researchReward;
	return {
		expandedSlots: core.expandedSlots,
		slotResults: result.slotResults,
		totalBerryEP: result.teamSummary.totalBerryEP,
		totalSkillEP: result.teamSummary.totalSkillEP,
		totalBerryZoneEP: result.teamSummary.totalBerryZoneEP ?? 0,
		grandTotalEPWithoutCooking: result.teamSummary.grandTotalEP,
		totalDreamShardsWithoutCooking: researchReward?.totalDreamShards ?? 0,
		totalResearchExpWithoutCooking: researchReward?.totalResearchExp ?? 0,
		skillDreamShards: result.teamSummary.totalDreamShardCount,
		dayNonCookingEP: core.dayNonCookingEP,
		dayIngredientEP: core.dayIngredientEP,
		dailySleepMeta: (researchReward?.dailyRewards ?? []).map((day) => ({
			dayIndex: day.dayIndex,
			sleepScore: day.sleepScore,
			dreamShardBonusCount: day.dreamShardBonusCount,
			researchExpBonusCount: day.researchExpBonusCount,
		})),
		researchRewardSettings: input.config.researchRewardSettings,
		initialSnorlaxEP: normalizeInitialSnorlaxEP(input.config.initialSnorlaxEP),
		seed: input.config.seed,
		startDayOfWeek,
		bonusSettings: input.bonusSettings,
		isEmpty: result.slotResults.size === 0,
	};
}

/**
 * スナップショットに料理設定を適用した EP・ゆめのかけら・リサーチEXP を返す。
 * 同じ入力で `runSimulation` を実行したときの結果と一致する。
 */
export function calculateSimulationMetricsWithCooking(
	snapshot: HelpingSimulationSnapshot,
	cookingSettings: CookingSimulationSettings,
): SimulationMetricsWithCooking {
	if (!cookingSettings.enabled || snapshot.isEmpty) {
		return {
			grandTotalEP: snapshot.grandTotalEPWithoutCooking,
			totalDreamShards: snapshot.totalDreamShardsWithoutCooking,
			totalResearchExp: snapshot.totalResearchExpWithoutCooking,
		};
	}
	const cookingResult = runCookingPostProcess(
		snapshot.expandedSlots,
		snapshot.slotResults,
		cookingSettings,
		snapshot.bonusSettings,
		snapshot.seed,
		snapshot.startDayOfWeek,
	);
	const grandTotalEP =
		snapshot.totalBerryEP +
		cookingResult.totalCookingEP +
		snapshot.totalSkillEP +
		snapshot.totalBerryZoneEP;

	const dailyInputs = snapshot.dailySleepMeta.map((meta) => ({
		dayIndex: meta.dayIndex,
		dayTotalEP:
			(snapshot.dayNonCookingEP[meta.dayIndex] ?? 0) +
			(cookingResult.dailySummaries[meta.dayIndex]?.totalCookingEP ?? 0),
		sleepScore: meta.sleepScore,
		dreamShardBonusCount: meta.dreamShardBonusCount,
		researchExpBonusCount: meta.researchExpBonusCount,
	}));
	const eventDreamShardBonus = resolveEventDreamShardBonus(
		snapshot.bonusSettings,
	);
	const researchReward = calculateResearchRewardSummary({
		fieldIndex: snapshot.bonusSettings.fieldIndex,
		isGoodCampTicketSet: snapshot.bonusSettings.isGoodCampTicketSet,
		skillDreamShards: snapshot.skillDreamShards,
		dailyInputs,
		settings: snapshot.researchRewardSettings,
		eventResearchDreamShardMultiplier:
			eventDreamShardBonus.researchDreamShardMultiplier,
		initialSnorlaxEP: snapshot.initialSnorlaxEP,
	});

	return {
		grandTotalEP,
		totalDreamShards: researchReward.totalDreamShards,
		totalResearchExp: researchReward.totalResearchExp,
	};
}

/**
 * スナップショットに料理設定を適用した総合計 EP。
 * 同じ入力で `runSimulation` を実行したときの `teamSummary.grandTotalEP` と一致する。
 */
export function calculateGrandTotalEPWithCooking(
	snapshot: HelpingSimulationSnapshot,
	cookingSettings: CookingSimulationSettings,
): number {
	return calculateSimulationMetricsWithCooking(snapshot, cookingSettings)
		.grandTotalEP;
}
