import { describe, expect, it } from "vitest";
import { getRecipeByName } from "./RecipeData";

describe("RecipeData", () => {
	it("uses corrected ingredients for sparkSpiceSpicyCola", () => {
		const recipe = getRecipeByName("sparkSpiceSpicyCola");

		expect(recipe).toBeDefined();
		expect(recipe?.ingredients).toEqual([
			{ name: "leek", count: 20 },
			{ name: "apple", count: 35 },
			{ name: "ginger", count: 20 },
			{ name: "coffee", count: 12 },
		]);
	});

	it("includes recipes added after the initial master data", () => {
		const expected = {
			bounceCurryUdon: {
				category: "curry",
				recipeBonus: 0.78,
				ingredients: [
					{ name: "ginger", count: 39 },
					{ name: "mushroom", count: 31 },
					{ name: "herb", count: 22 },
					{ name: "sausage", count: 20 },
				],
			},
			grassKnotSaladWrap: {
				category: "salad",
				recipeBonus: 0.82,
				ingredients: [
					{ name: "nuts", count: 30 },
					{ name: "avocado", count: 22 },
					{ name: "ginger", count: 36 },
					{ name: "tomato", count: 33 },
				],
			},
			neroliRestorativeTea: {
				category: "dessert",
				recipeBonus: 0.25,
				ingredients: [
					{ name: "apple", count: 15 },
					{ name: "ginger", count: 11 },
					{ name: "mushroom", count: 9 },
				],
			},
			steadfastGingerCookies: {
				category: "dessert",
				recipeBonus: 0.25,
				ingredients: [
					{ name: "cacao", count: 5 },
					{ name: "egg", count: 4 },
					{ name: "honey", count: 14 },
					{ name: "ginger", count: 12 },
				],
			},
			hustleProteinSmoothie: {
				category: "dessert",
				recipeBonus: 0.205,
				ingredients: [
					{ name: "soy", count: 15 },
					{ name: "cacao", count: 8 },
				],
			},
			sweetScentChocolateCake: {
				category: "dessert",
				recipeBonus: 0.205,
				ingredients: [
					{ name: "cacao", count: 8 },
					{ name: "milk", count: 7 },
					{ name: "honey", count: 9 },
				],
			},
			seedBombNaanAndCurry: {
				category: "curry",
				recipeBonus: 0.25,
				ingredients: [
					{ name: "corn", count: 12 },
					{ name: "pumpkin", count: 12 },
					{ name: "nuts", count: 15 },
				],
			},
			greengrassCurryBun: {
				category: "curry",
				recipeBonus: 0.48,
				ingredients: [
					{ name: "soy", count: 8 },
					{ name: "oil", count: 15 },
					{ name: "herb", count: 20 },
					{ name: "ginger", count: 20 },
				],
			},
			slowpokeTailRollCake: {
				category: "dessert",
				recipeBonus: 0.61,
				ingredients: [
					{ name: "soy", count: 22 },
					{ name: "egg", count: 33 },
					{ name: "tail", count: 10 },
					{ name: "nuts", count: 26 },
				],
			},
		} as const;

		for (const [name, recipe] of Object.entries(expected)) {
			const actual = getRecipeByName(name);
			expect(actual?.category).toBe(recipe.category);
			expect(actual?.recipeBonus).toBe(recipe.recipeBonus);
			expect(actual?.ingredients).toEqual(recipe.ingredients);
		}
	});
});
