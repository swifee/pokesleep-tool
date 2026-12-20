import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_RESEARCH_REWARD_SETTINGS } from "../types/ResearchRewardTypes";
import ResearchRewardSettingsPanel from "./ResearchRewardSettingsPanel";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (_key: string, defaultValue?: string) => defaultValue ?? _key,
	}),
}));

describe("ResearchRewardSettingsPanel", () => {
	it("カンストスイッチをONにすると isResearchRankMax=true で onChange が呼ばれる", () => {
		const onChange = vi.fn();
		render(
			<ResearchRewardSettingsPanel
				settings={DEFAULT_RESEARCH_REWARD_SETTINGS}
				onChange={onChange}
			/>,
		);

		const switchWrapper = screen.getByTestId("research-rank-max-switch");
		const checkbox = switchWrapper.querySelector("input");
		expect(checkbox).not.toBeNull();
		if (checkbox) {
			fireEvent.click(checkbox);
		}

		expect(onChange).toHaveBeenCalledWith({
			...DEFAULT_RESEARCH_REWARD_SETTINGS,
			isResearchRankMax: true,
		});
	});
});
