import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_RESEARCH_REWARD_SETTINGS } from "../types/ResearchRewardTypes";
import { createDefaultTimelineBonusSettings } from "../utils/TimelineBonusSettingsBridge";
import ResearchRewardSettingsPanel from "./ResearchRewardSettingsPanel";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (
			_key: string,
			defaultValue?: string,
			options?: Record<string, unknown>,
		) => {
			if (!defaultValue) {
				return _key;
			}
			return defaultValue.replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
				String(options?.[name] ?? ""),
			);
		},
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

	it("ホリデー2026選択時はリサーチ・スキル2倍のイベントボーナス適用通知を表示する", () => {
		const onChange = vi.fn();
		const bonusSettings = {
			...createDefaultTimelineBonusSettings(),
			event: "holiday 2026",
		};
		render(
			<ResearchRewardSettingsPanel
				settings={{
					...DEFAULT_RESEARCH_REWARD_SETTINGS,
					researchDreamShardMultiplier: 2,
				}}
				bonusSettings={bonusSettings}
				onChange={onChange}
			/>,
		);

		const notice = screen.getByTestId("event-dream-shard-bonus-notice");
		expect(notice.textContent).toContain("リサーチゆめのかけら ×2");
		expect(notice.textContent).toContain("ゆめのかけらスキル ×2");
		expect(notice.textContent).toContain("リサーチ ×4");
		expect(notice.textContent).toContain("スキル ×2");
	});
});
