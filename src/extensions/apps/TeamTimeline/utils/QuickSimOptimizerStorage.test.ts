import { beforeEach, describe, expect, it } from "vitest";
import {
	DEFAULT_QUICK_SIM_INGREDIENT_TOTAL_COUNT,
	DEFAULT_QUICK_SIM_OPTIMIZER_OBJECTIVE,
	QUICK_SIM_INGREDIENT_COUNT_LIMIT,
} from "../types/QuickSimOptimizerTypes";
import {
	loadQuickSimIngredientSearchSettings,
	loadQuickSimOptimizerObjective,
	normalizeQuickSimIngredientSearchSettings,
	normalizeQuickSimOptimizerObjective,
	STORAGE_KEY_QUICK_SIM_OPTIMIZER,
	saveQuickSimIngredientSearchSettings,
	saveQuickSimOptimizerObjective,
} from "./QuickSimOptimizerStorage";

describe("QuickSimOptimizerStorage", () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it("returns the defaults when nothing is stored or the value is garbage", () => {
		expect(loadQuickSimIngredientSearchSettings()).toEqual({
			totalCount: DEFAULT_QUICK_SIM_INGREDIENT_TOTAL_COUNT,
			maxCountByIngredient: {},
		});
		expect(loadQuickSimOptimizerObjective()).toBe(
			DEFAULT_QUICK_SIM_OPTIMIZER_OBJECTIVE,
		);
		localStorage.setItem(STORAGE_KEY_QUICK_SIM_OPTIMIZER, "{not json");
		expect(loadQuickSimIngredientSearchSettings().totalCount).toBe(
			DEFAULT_QUICK_SIM_INGREDIENT_TOTAL_COUNT,
		);
		expect(loadQuickSimOptimizerObjective()).toBe(
			DEFAULT_QUICK_SIM_OPTIMIZER_OBJECTIVE,
		);
		expect(normalizeQuickSimIngredientSearchSettings([1, 2])).toEqual({
			totalCount: DEFAULT_QUICK_SIM_INGREDIENT_TOTAL_COUNT,
			maxCountByIngredient: {},
		});
		expect(normalizeQuickSimOptimizerObjective({ objective: "unknown" })).toBe(
			DEFAULT_QUICK_SIM_OPTIMIZER_OBJECTIVE,
		);
	});

	it("clamps counts to non-negative integers within the limit and drops unknown ingredients", () => {
		const normalized = normalizeQuickSimIngredientSearchSettings({
			totalCount: 12345.6,
			maxCountByIngredient: {
				apple: 210.9,
				milk: -30,
				honey: "60",
				unknownIngredient: 90,
				soy: Number.POSITIVE_INFINITY,
			},
		});
		expect(normalized.totalCount).toBe(QUICK_SIM_INGREDIENT_COUNT_LIMIT);
		expect(normalized.maxCountByIngredient).toEqual({
			apple: 210,
			milk: 0,
			honey: 0,
			soy: 0,
		});
	});

	it("round-trips through localStorage without clobbering objective or ingredient settings", () => {
		saveQuickSimIngredientSearchSettings({
			totalCount: 800,
			maxCountByIngredient: { apple: 210, tomato: 60 },
		});
		saveQuickSimOptimizerObjective("dreamShards");

		expect(loadQuickSimIngredientSearchSettings()).toEqual({
			totalCount: 800,
			maxCountByIngredient: { apple: 210, tomato: 60 },
		});
		expect(loadQuickSimOptimizerObjective()).toBe("dreamShards");

		// 初期食材側を更新しても objective が維持されること
		saveQuickSimIngredientSearchSettings({
			totalCount: 600,
			maxCountByIngredient: { milk: 120 },
		});
		expect(loadQuickSimOptimizerObjective()).toBe("dreamShards");
		expect(loadQuickSimIngredientSearchSettings()).toEqual({
			totalCount: 600,
			maxCountByIngredient: { milk: 120 },
		});
	});
});
