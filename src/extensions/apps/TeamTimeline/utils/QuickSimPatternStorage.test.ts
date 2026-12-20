import { beforeEach, describe, expect, test } from "vitest";
import {
	applyQuickSimPattern,
	deleteQuickSimPattern,
	loadQuickSimPatterns,
	renameQuickSimPattern,
	STORAGE_KEY_QUICK_SIM_PATTERNS,
	saveQuickSimPattern,
} from "./QuickSimPatternStorage";

beforeEach(() => {
	localStorage.clear();
});

describe("QuickSimPatternStorage", () => {
	test("saves members and conditions, loads them back", () => {
		localStorage.setItem("PstTeamTimelineQuickSimV1", "members-a");
		localStorage.setItem("PstTeamTimelineCookingSettings", "salad");
		localStorage.setItem("PstTeamTimelineBonusSettings", "ice-x3");
		localStorage.setItem("Unrelated", "keep");

		const pattern = saveQuickSimPattern("ホリデー2026 サラダ氷×3");
		expect(loadQuickSimPatterns()).toHaveLength(1);
		expect(pattern.entries).toEqual({
			PstTeamTimelineQuickSimV1: "members-a",
			PstTeamTimelineCookingSettings: "salad",
			PstTeamTimelineBonusSettings: "ice-x3",
		});

		// Change current settings, then restore the pattern.
		localStorage.setItem("PstTeamTimelineQuickSimV1", "members-b");
		localStorage.setItem("PstTeamTimelineCookingSettings", "curry");
		localStorage.setItem("PstTeamTimelineConfig", "other-field");
		applyQuickSimPattern(pattern);
		expect(localStorage.getItem("PstTeamTimelineQuickSimV1")).toBe("members-a");
		expect(localStorage.getItem("PstTeamTimelineCookingSettings")).toBe(
			"salad",
		);
		expect(localStorage.getItem("PstTeamTimelineBonusSettings")).toBe("ice-x3");
		// Keys absent from the pattern are removed; unrelated keys stay.
		expect(localStorage.getItem("PstTeamTimelineConfig")).toBeNull();
		expect(localStorage.getItem("Unrelated")).toBe("keep");
	});

	test("saving with the same name overwrites", () => {
		localStorage.setItem("PstTeamTimelineQuickSimV1", "v1");
		saveQuickSimPattern("pattern");
		localStorage.setItem("PstTeamTimelineQuickSimV1", "v2");
		saveQuickSimPattern("pattern");
		const patterns = loadQuickSimPatterns();
		expect(patterns).toHaveLength(1);
		expect(patterns[0].entries.PstTeamTimelineQuickSimV1).toBe("v2");
	});

	test("renames and deletes", () => {
		const pattern = saveQuickSimPattern("before");
		renameQuickSimPattern(pattern.id, "after");
		expect(loadQuickSimPatterns()[0].name).toBe("after");
		deleteQuickSimPattern(pattern.id);
		expect(loadQuickSimPatterns()).toEqual([]);
	});

	test("returns empty for missing or broken data", () => {
		expect(loadQuickSimPatterns()).toEqual([]);
		localStorage.setItem(STORAGE_KEY_QUICK_SIM_PATTERNS, "not json");
		expect(loadQuickSimPatterns()).toEqual([]);
	});
});
