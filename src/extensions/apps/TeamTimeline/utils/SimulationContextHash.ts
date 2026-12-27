import type { CookingSimulationSettings } from "../types/CookingTypes";
import type { ResearchRewardSettings } from "../types/ResearchRewardTypes";
import type { TimelineBonusSettings } from "../types/TimelineBonusSettingsTypes";
import type { TimeSlot, Weekday } from "../types/TimeSlotTypes";

interface SimulationContextHashInput {
	bonusSettings: TimelineBonusSettings;
	cookingSettings: CookingSimulationSettings;
	initialEnergy: number;
	simulationDays: number;
	/** スキル連続不発天井の考慮 */
	pityProc: boolean;
	/** 集計期間の開始曜日 */
	startDayOfWeek: Weekday;
	timeSlots: TimeSlot[];
	/** リサーチ報酬設定（指定時のみハッシュへ含める） */
	researchRewardSettings?: ResearchRewardSettings;
	/** 開始時EP（0 のときは従来ハッシュを保つため含めない） */
	initialSnorlaxEP?: number;
	/** 初日の開始時刻（未設定のときは従来ハッシュを保つため含めない） */
	startTimeMinutes?: number | null;
}

type StableValue =
	| null
	| boolean
	| number
	| string
	| StableValue[]
	| { [key: string]: StableValue };

function normalizeStableValue(value: unknown): StableValue {
	if (value === null) {
		return null;
	}
	if (typeof value === "boolean" || typeof value === "string") {
		return value;
	}
	if (typeof value === "number") {
		return Number.isFinite(value) ? value : null;
	}
	if (Array.isArray(value)) {
		return value.map((item) => normalizeStableValue(item));
	}
	if (typeof value === "object") {
		const normalized: { [key: string]: StableValue } = {};
		const entries = Object.entries(value as Record<string, unknown>)
			.filter(([, entryValue]) => entryValue !== undefined)
			.sort(([left], [right]) => left.localeCompare(right));
		entries.forEach(([key, entryValue]) => {
			normalized[key] = normalizeStableValue(entryValue);
		});
		return normalized;
	}
	return String(value);
}

function stableStringify(value: unknown): string {
	return JSON.stringify(normalizeStableValue(value));
}

function createHash(source: string): string {
	let hash = 2166136261;
	for (let index = 0; index < source.length; index += 1) {
		hash ^= source.charCodeAt(index);
		hash = Math.imul(hash, 16777619);
	}
	return `v1-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export function buildSimulationContextHash(
	input: SimulationContextHashInput,
): string {
	return createHash(
		stableStringify({
			bonusSettings: input.bonusSettings,
			cookingSettings: input.cookingSettings,
			initialEnergy: input.initialEnergy,
			simulationDays: input.simulationDays,
			pityProc: input.pityProc,
			startDayOfWeek: input.startDayOfWeek,
			timeSlots: input.timeSlots,
			...(input.researchRewardSettings !== undefined
				? { researchRewardSettings: input.researchRewardSettings }
				: {}),
			...(input.initialSnorlaxEP !== undefined && input.initialSnorlaxEP > 0
				? { initialSnorlaxEP: input.initialSnorlaxEP }
				: {}),
			...(input.startTimeMinutes !== undefined &&
			input.startTimeMinutes !== null
				? { startTimeMinutes: input.startTimeMinutes }
				: {}),
		}),
	);
}
