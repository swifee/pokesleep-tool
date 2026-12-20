import {
	FormControlLabel,
	MenuItem,
	Select,
	type SelectChangeEvent,
	Switch,
	Typography,
} from "@mui/material";
import { styled } from "@mui/system";
import React from "react";
import { useTranslation } from "react-i18next";
import {
	DROWSY_POWER_MULTIPLIER_OPTIONS,
	normalizeResearchRewardSettings,
	RESEARCH_REWARD_MULTIPLIER_OPTIONS,
	type ResearchRewardSettings,
} from "../types/ResearchRewardTypes";

interface ResearchRewardSettingsPanelProps {
	settings?: ResearchRewardSettings;
	onChange: (next: ResearchRewardSettings) => void;
}

/**
 * 睡眠リサーチによるゆめのかけら・リサーチEXPのシミュレーション設定パネル。
 * リサーチランク上限（カンスト）や、イベント・おこう等の倍率を設定する。
 */
const ResearchRewardSettingsPanel = React.memo(
	({ settings, onChange }: ResearchRewardSettingsPanelProps) => {
		const { t } = useTranslation();
		const normalized = normalizeResearchRewardSettings(settings);

		const handleRankMaxChange = React.useCallback(
			(event: React.ChangeEvent<HTMLInputElement>) => {
				onChange({
					...normalized,
					isResearchRankMax: event.target.checked,
				});
			},
			[normalized, onChange],
		);

		const handleDreamShardMultiplierChange = React.useCallback(
			(event: SelectChangeEvent<number>) => {
				onChange({
					...normalized,
					researchDreamShardMultiplier: Number(event.target.value),
				});
			},
			[normalized, onChange],
		);

		const handleResearchExpMultiplierChange = React.useCallback(
			(event: SelectChangeEvent<number>) => {
				onChange({
					...normalized,
					researchExpMultiplier: Number(event.target.value),
				});
			},
			[normalized, onChange],
		);

		const handleDrowsyPowerMultiplierChange = React.useCallback(
			(event: SelectChangeEvent<number>) => {
				onChange({
					...normalized,
					drowsyPowerMultiplier: Number(event.target.value),
				});
			},
			[normalized, onChange],
		);

		return (
			<Container data-testid="research-reward-settings-panel">
				<SectionTitle variant="subtitle2">
					{t("TeamTimeline.research reward settings", "リサーチ報酬設定")}
				</SectionTitle>

				<FormControlLabel
					control={
						<Switch
							checked={normalized.isResearchRankMax}
							onChange={handleRankMaxChange}
							data-testid="research-rank-max-switch"
						/>
					}
					label={t(
						"TeamTimeline.research rank max",
						"リサーチランク上限（カンスト）",
					)}
				/>
				<HelperText variant="body2" color="text.secondary">
					{t(
						"TeamTimeline.research rank max note",
						"ONのとき、リサーチEXPを1:1でゆめのかけらに変換して合計に加算します。",
					)}
				</HelperText>

				<SectionRow>
					<span>
						{t(
							"TeamTimeline.research dream shard multiplier",
							"リサーチゆめのかけら倍率",
						)}
						:
					</span>
					<Select
						size="small"
						variant="standard"
						value={normalized.researchDreamShardMultiplier}
						onChange={handleDreamShardMultiplierChange}
						data-testid="research-dream-shard-multiplier-select"
						sx={{ minWidth: "7rem" }}
					>
						{RESEARCH_REWARD_MULTIPLIER_OPTIONS.map((option) => (
							<MenuItem key={option} value={option}>
								×{option}
							</MenuItem>
						))}
					</Select>
				</SectionRow>

				<SectionRow>
					<span>
						{t("TeamTimeline.research exp multiplier", "リサーチEXP倍率")}:
					</span>
					<Select
						size="small"
						variant="standard"
						value={normalized.researchExpMultiplier}
						onChange={handleResearchExpMultiplierChange}
						data-testid="research-exp-multiplier-select"
						sx={{ minWidth: "7rem" }}
					>
						{RESEARCH_REWARD_MULTIPLIER_OPTIONS.map((option) => (
							<MenuItem key={option} value={option}>
								×{option}
							</MenuItem>
						))}
					</Select>
				</SectionRow>

				<SectionRow>
					<span>
						{t("TeamTimeline.drowsy power multiplier", "ねむけパワー倍率")}:
					</span>
					<Select
						size="small"
						variant="standard"
						value={normalized.drowsyPowerMultiplier}
						onChange={handleDrowsyPowerMultiplierChange}
						data-testid="drowsy-power-multiplier-select"
						sx={{ minWidth: "7rem" }}
					>
						{DROWSY_POWER_MULTIPLIER_OPTIONS.map((option) => (
							<MenuItem key={option} value={option}>
								×{option}
							</MenuItem>
						))}
					</Select>
				</SectionRow>

				<HelperText variant="body2" color="text.secondary" sx={{ mt: 1 }}>
					{t(
						"TeamTimeline.research reward estimation note",
						"※各島の期待値はオープンソースの寝顔・SPOデータに基づく事前計算テーブルから算出しています（EX島はEX SPO換算による推定値）。",
					)}
				</HelperText>
			</Container>
		);
	},
);

const Container = styled("div")({
	border: "1px solid #e1e1e1",
	borderRadius: "8px",
	padding: "10px 12px",
	marginBottom: "16px",
});

const SectionTitle = styled(Typography)({
	marginTop: "2px",
	marginBottom: "6px",
});

const SectionRow = styled("div")({
	display: "flex",
	alignItems: "center",
	justifyContent: "space-between",
	gap: "8px",
	marginTop: "8px",
	fontSize: "0.9rem",
});

const HelperText = styled(Typography)({
	fontSize: "0.78rem",
	lineHeight: 1.4,
});

export default ResearchRewardSettingsPanel;
