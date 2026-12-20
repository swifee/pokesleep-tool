/**
 * QuickSimOptimizerStorage.ts
 * 起用率最適化パネルの探索設定（初期食材の上限設定・最適化目的）の正規化と
 * localStorage への永続化。対象（起用率 / 初期食材 / 両方）は保存しない。
 *
 * 保存キー `PstTeamTimelineQuickSimOptimizerV1` はサーバー同期（KV）および
 * 名前付きパターン（`PstTeamTimelineQuickSimPatternsV1`）の対象に含まれる。
 */

import {
	type IngredientName,
	IngredientNames,
} from "../../../../data/pokemons";
import {
	createDefaultQuickSimIngredientSearchSettings,
	DEFAULT_QUICK_SIM_OPTIMIZER_OBJECTIVE,
	isQuickSimOptimizerObjective,
	QUICK_SIM_INGREDIENT_COUNT_LIMIT,
	type QuickSimIngredientSearchSettings,
	type QuickSimOptimizerObjective,
} from "../types/QuickSimOptimizerTypes";

export const STORAGE_KEY_QUICK_SIM_OPTIMIZER =
	"PstTeamTimelineQuickSimOptimizerV1";

/** localStorage に保存する最適化パネル設定 */
export interface StoredQuickSimOptimizerSettings
	extends QuickSimIngredientSearchSettings {
	/** 最適化の目的（"ep" | "dreamShards" | "researchExp"） */
	objective: QuickSimOptimizerObjective;
}

function normalizeCount(value: unknown, fallback: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		return fallback;
	}
	return Math.max(
		0,
		Math.min(QUICK_SIM_INGREDIENT_COUNT_LIMIT, Math.floor(value)),
	);
}

/** 不正な値を既定値に置き換える。個数は 0〜上限の整数に丸める */
export function normalizeQuickSimIngredientSearchSettings(
	parsed: unknown,
): QuickSimIngredientSearchSettings {
	const defaults = createDefaultQuickSimIngredientSearchSettings();
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return defaults;
	}
	const record = parsed as Record<string, unknown>;
	const maxCountByIngredient: Partial<Record<IngredientName, number>> = {};
	const rawMax = record.maxCountByIngredient;
	if (typeof rawMax === "object" && rawMax !== null && !Array.isArray(rawMax)) {
		const maxRecord = rawMax as Record<string, unknown>;
		for (const name of IngredientNames) {
			const value = maxRecord[name];
			if (value === undefined) {
				continue;
			}
			maxCountByIngredient[name] = normalizeCount(value, 0);
		}
	}
	return {
		totalCount: normalizeCount(record.totalCount, defaults.totalCount),
		maxCountByIngredient,
	};
}

/** 保存オブジェクトまたは文字列から最適化目的を正規化する（不正値は "ep"） */
export function normalizeQuickSimOptimizerObjective(
	parsed: unknown,
): QuickSimOptimizerObjective {
	if (typeof parsed === "string" && isQuickSimOptimizerObjective(parsed)) {
		return parsed;
	}
	if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
		const candidate = (parsed as Record<string, unknown>).objective;
		if (
			typeof candidate === "string" &&
			isQuickSimOptimizerObjective(candidate)
		) {
			return candidate;
		}
	}
	return DEFAULT_QUICK_SIM_OPTIMIZER_OBJECTIVE;
}

/** localStorage の生 JSON を読み込む（未保存・破損時は null） */
function readRawOptimizerStorage(): unknown {
	try {
		const raw = localStorage.getItem(STORAGE_KEY_QUICK_SIM_OPTIMIZER);
		if (!raw) {
			return null;
		}
		return JSON.parse(raw);
	} catch {
		return null;
	}
}

/** 初期食材設定と最適化目的をまとめて永続化する */
function writeStoredOptimizerSettings(
	settings: StoredQuickSimOptimizerSettings,
): void {
	try {
		localStorage.setItem(
			STORAGE_KEY_QUICK_SIM_OPTIMIZER,
			JSON.stringify(settings),
		);
	} catch {
		// 保存できない環境（容量超過・プライベートモードなど）では黙って諦める
	}
}

export function saveQuickSimIngredientSearchSettings(
	settings: QuickSimIngredientSearchSettings,
): void {
	const currentObjective = loadQuickSimOptimizerObjective();
	writeStoredOptimizerSettings({
		...settings,
		objective: currentObjective,
	});
}

export function loadQuickSimIngredientSearchSettings(): QuickSimIngredientSearchSettings {
	const parsed = readRawOptimizerStorage();
	if (parsed === null) {
		return createDefaultQuickSimIngredientSearchSettings();
	}
	return normalizeQuickSimIngredientSearchSettings(parsed);
}

/** 最適化の目的（"ep" | "dreamShards" | "researchExp"）を読み込む */
export function loadQuickSimOptimizerObjective(): QuickSimOptimizerObjective {
	const parsed = readRawOptimizerStorage();
	if (parsed === null) {
		return DEFAULT_QUICK_SIM_OPTIMIZER_OBJECTIVE;
	}
	return normalizeQuickSimOptimizerObjective(parsed);
}

/** 最適化の目的を保存する（既存の初期食材探索設定は保持する） */
export function saveQuickSimOptimizerObjective(
	objective: QuickSimOptimizerObjective,
): void {
	const currentIngredients = loadQuickSimIngredientSearchSettings();
	writeStoredOptimizerSettings({
		...currentIngredients,
		objective,
	});
}
