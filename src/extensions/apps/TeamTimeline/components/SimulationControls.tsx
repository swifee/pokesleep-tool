import SettingsIcon from "@mui/icons-material/Settings";
import {
	Box,
	Button,
	Checkbox,
	FormControlLabel,
	IconButton,
	MenuItem,
	Select,
	Switch,
	TextField,
	Typography,
} from "@mui/material";
import React from "react";
import { useTranslation } from "react-i18next";
import fields, {
	getFavoriteBerries,
	isExpertField,
} from "../../../../data/fields";
import {
	allFavoriteFieldIndex,
	noFavoriteFieldIndex,
} from "../../../../util/PokemonStrength";
import type { CookingCategory } from "../types/CookingTypes";
import { TRIAL_COUNT_OPTIONS } from "../types/MultiTrialTypes";
import type { TimelineBonusSettings } from "../types/TimelineBonusSettingsTypes";
import {
	isWeekday,
	MAX_SIMULATION_DAYS,
	normalizeStartTimeMinutes,
	resolveStartDayOfWeek,
	type Weekday,
} from "../types/TimeSlotTypes";
import { formatTime, parseTime } from "../utils/TimeSlotUtils";
import {
	getWeekdayDefaultLabel,
	getWeekdayLabelKey,
	WEEKDAY_SELECT_ORDER,
} from "../utils/WeekdayUtils";

interface SimulationControlsProps {
	bonusSettings: TimelineBonusSettings;
	fieldIndex: number;
	isGoodCampTicketSet: boolean;
	cookingSimEnabled: boolean;
	cookingCategory: CookingCategory;
	eventName: string;
	seedMode: "random" | "fixed";
	seed: number;
	simulationDays: number;
	/** 集計期間の開始曜日 */
	startDayOfWeek: Weekday;
	/** 開始時点の累積カビゴンエナジー（EP）。週途中から残り日数を計算するときに入力する */
	initialSnorlaxEP?: number;
	/** 初日の開始時刻（0時からの経過分）。一日の途中から計算するときに入力する */
	startTimeMinutes?: number | null;
	multiTrialCount: number;
	simulationLoading: boolean;
	simulationProgress: number;
	isTeamEmpty: boolean;
	onFieldIndexChange: (fieldIndex: number) => void;
	onGoodCampTicketChange: (enabled: boolean) => void;
	onCookingSimEnabledChange: (enabled: boolean) => void;
	onCookingCategoryChange: (category: CookingCategory) => void;
	onOpenSettingsTab: () => void;
	onSeedModeChange: (mode: "random" | "fixed") => void;
	onSeedChange: (seed: number) => void;
	onSimulationDaysChange: (days: number) => void;
	onStartDayOfWeekChange: (weekday: Weekday) => void;
	onInitialSnorlaxEPChange?: (ep: number) => void;
	onStartTimeMinutesChange?: (minutes: number | null) => void;
	onTrialCountChange: (count: number) => void;
	onRunSimulation: () => void;
}

const CONTROL_LABEL_STYLE = {
	fontSize: "10px",
	lineHeight: "13px",
	letterSpacing: "-0.5px",
};

const CONTROL_VALUE_STYLE = {
	fontSize: "12px",
	lineHeight: "15px",
	letterSpacing: "-0.48px",
};

const COMPACT_CONTROL_WIDTH = "70px";
const COMPACT_CONTROL_RADIUS = "6px";

const CONTROLS_PANEL_STYLE = {
	display: "flex",
	flexDirection: "column",
	width: "100%",
	boxSizing: "border-box",
	gap: "6px",
	mb: "8px",
	px: "6px",
	pt: "5px",
	pb: "8px",
	borderRadius: COMPACT_CONTROL_RADIUS,
	backgroundColor: "#fff",
};

const PROGRESS_TRACK_BACKGROUND = "#94bffc";

export const SimulationControls: React.FC<SimulationControlsProps> = ({
	bonusSettings,
	fieldIndex,
	isGoodCampTicketSet,
	cookingSimEnabled,
	cookingCategory,
	eventName,
	seedMode,
	seed,
	simulationDays,
	startDayOfWeek,
	initialSnorlaxEP = 0,
	startTimeMinutes = null,
	multiTrialCount,
	simulationLoading,
	simulationProgress,
	isTeamEmpty,
	onCookingSimEnabledChange,
	onCookingCategoryChange,
	onOpenSettingsTab,
	onSeedModeChange,
	onSeedChange,
	onSimulationDaysChange,
	onStartDayOfWeekChange,
	onInitialSnorlaxEPChange,
	onStartTimeMinutesChange,
	onTrialCountChange,
	onRunSimulation,
}) => {
	const { t } = useTranslation();
	// 1週間のときは最終日が日曜になるよう月曜固定（選択不可）
	const isStartDayOfWeekLocked = simulationDays >= MAX_SIMULATION_DAYS;
	const displayedStartDayOfWeek = resolveStartDayOfWeek(
		simulationDays,
		startDayOfWeek,
	);
	const clampedProgress = Math.max(0, Math.min(100, simulationProgress));
	const eventLabel =
		eventName === "none"
			? t("no event", "イベントなし")
			: eventName === "custom"
				? `${t("event", "イベント")}: ${t("events.advanced", "詳細設定")}`
				: t(`events.${eventName}`, eventName);
	const selectedField =
		fieldIndex >= 0
			? fields.find((field) => field.index === fieldIndex)
			: undefined;
	const favoriteTypeLabels = React.useMemo(() => {
		if (fieldIndex < 0) {
			return [];
		}
		const fixedBerries = getFavoriteBerries(fieldIndex);
		const favoriteTypes =
			fixedBerries.length === 3 ? fixedBerries : bonusSettings.favoriteType;
		return favoriteTypes.map((type) => t(`types.${type}`, type));
	}, [bonusSettings.favoriteType, fieldIndex, t]);
	const expertEffectLabel = React.useMemo(() => {
		if (!isExpertField(fieldIndex)) {
			return null;
		}
		if (bonusSettings.expertEffect === "ing") {
			return t("expert ing effect", "食材+1");
		}
		if (bonusSettings.expertEffect === "skill") {
			return t("expert skill effect", "スキル 1.25倍");
		}
		return t("expert berry effect", "きのみエナジー2.4倍");
	}, [bonusSettings.expertEffect, fieldIndex, t]);
	const fieldLabel = React.useMemo(() => {
		if (fieldIndex === noFavoriteFieldIndex) {
			return t("no favorite berries", "きのみ得意なし");
		}
		if (fieldIndex === allFavoriteFieldIndex) {
			return t("all favorite berries", "全きのみ得意");
		}
		if (!selectedField) {
			return t("research area", "フィールド");
		}
		const details = expertEffectLabel
			? [...favoriteTypeLabels, expertEffectLabel]
			: favoriteTypeLabels;
		const areaLabel = t(`area.${selectedField.index}`, selectedField.name);
		return details.length > 0
			? `${areaLabel}(${details.join("/")})`
			: areaLabel;
	}, [expertEffectLabel, favoriteTypeLabels, fieldIndex, selectedField, t]);
	const campTicketLabel = `${t("good camp ticket (short)", "キャンチケ")}${t(
		isGoodCampTicketSet ? "on" : "off",
		isGoodCampTicketSet ? "ON" : "OFF",
	)}`;

	const handleCookingSimToggle = (
		event: React.ChangeEvent<HTMLInputElement>,
		checked: boolean,
	) => {
		onCookingSimEnabledChange(
			typeof checked === "boolean" ? checked : event.target.checked,
		);
	};

	const handleCookingCategoryChange = (event: {
		target: { value: unknown };
	}) => {
		onCookingCategoryChange(String(event.target.value) as CookingCategory);
	};
	const renderCookingCategoryValue = (value: unknown) => {
		if (value === "curry") {
			return t(
				"TeamTimeline.simulation cooking category curry short",
				"カレー",
			);
		}
		if (value === "dessert") {
			return t(
				"TeamTimeline.simulation cooking category dessert short",
				"デザート",
			);
		}
		return t("TeamTimeline.cooking salad", "サラダ");
	};

	const handleSeedModeToggle = (event: React.ChangeEvent<HTMLInputElement>) => {
		onSeedModeChange(event.target.checked ? "fixed" : "random");
	};

	const handleSeedInputChange = (
		event: React.ChangeEvent<HTMLInputElement>,
	) => {
		const value = Number.parseInt(event.target.value, 10);
		if (!Number.isNaN(value)) {
			onSeedChange(value);
		}
	};

	const handleTrialCountChange = (event: { target: { value: unknown } }) => {
		onTrialCountChange(Number(event.target.value));
	};

	const handleSimulationDaysChange = (event: {
		target: { value: unknown };
	}) => {
		onSimulationDaysChange(Number(event.target.value));
	};

	const handleStartDayOfWeekChange = (event: {
		target: { value: unknown };
	}) => {
		const weekday = Number(event.target.value);
		if (isWeekday(weekday)) {
			onStartDayOfWeekChange(weekday);
		}
	};

	const handleInitialSnorlaxEPChange = (
		event: React.ChangeEvent<HTMLInputElement>,
	) => {
		// カンマ区切りで貼り付けても受け付ける。空欄は 0 とする。
		const digits = event.target.value.replace(/[^0-9]/g, "");
		onInitialSnorlaxEPChange?.(digits === "" ? 0 : Number.parseInt(digits, 10));
	};

	const normalizedStartTimeMinutes =
		normalizeStartTimeMinutes(startTimeMinutes);
	const handleStartTimeChange = (
		event: React.ChangeEvent<HTMLInputElement>,
	) => {
		// 空欄は未設定（一日の始まりから計算する従来動作）に戻す
		const value = event.target.value;
		onStartTimeMinutesChange?.(
			value === "" ? null : normalizeStartTimeMinutes(parseTime(value)),
		);
	};

	return (
		<Box sx={CONTROLS_PANEL_STYLE} data-testid="simulation-controls-panel">
			<Box
				sx={{
					display: "flex",
					alignItems: "center",
					flexWrap: "wrap",
					gap: "6px",
				}}
			>
				<Box
					sx={{
						display: "inline-flex",
						alignItems: "center",
						flexWrap: "wrap",
						gap: "8px",
					}}
				>
					<Typography
						sx={{ ...CONTROL_LABEL_STYLE, whiteSpace: "nowrap" }}
						data-testid="field-summary-text"
					>
						{fieldLabel}
					</Typography>
					<Typography
						sx={{ ...CONTROL_LABEL_STYLE, whiteSpace: "nowrap" }}
						data-testid="camp-ticket-summary-text"
					>
						{campTicketLabel}
					</Typography>
					<Typography
						sx={{ ...CONTROL_LABEL_STYLE, whiteSpace: "nowrap" }}
						data-testid="event-summary-text"
					>
						{eventLabel}
					</Typography>
				</Box>
				<IconButton
					size="small"
					onClick={onOpenSettingsTab}
					data-testid="event-settings-button"
					aria-label={t("TeamTimeline.open settings", "設定を開く")}
					sx={{ p: "2px" }}
				>
					<SettingsIcon sx={{ fontSize: "16px" }} />
				</IconButton>
			</Box>

			<Box
				sx={{
					display: "flex",
					alignItems: "center",
					flexWrap: "wrap",
					gap: "8px",
				}}
			>
				<FormControlLabel
					sx={{ m: 0 }}
					labelPlacement="start"
					control={
						<Switch
							checked={cookingSimEnabled}
							onChange={handleCookingSimToggle}
							size="small"
							inputProps={{ "aria-label": "cooking-sim-switch" }}
						/>
					}
					label={
						<Typography sx={{ ...CONTROL_LABEL_STYLE, whiteSpace: "nowrap" }}>
							{t("TeamTimeline.simulation cooking short", "料理")}
						</Typography>
					}
				/>

				<Select
					value={cookingCategory}
					onChange={handleCookingCategoryChange}
					renderValue={renderCookingCategoryValue}
					data-testid="cooking-category-select"
					disabled={!cookingSimEnabled}
					size="small"
					sx={{
						width: COMPACT_CONTROL_WIDTH,
						height: "20px",
						"& .MuiSelect-select": {
							...CONTROL_VALUE_STYLE,
							py: "1px",
							pl: "5px",
							pr: "18px !important",
						},
						"& .MuiSelect-icon": {
							right: "2px",
							fontSize: "18px",
						},
					}}
				>
					<MenuItem value="curry" sx={CONTROL_VALUE_STYLE}>
						{t("TeamTimeline.cooking curry", "カレー・シチュー")}
					</MenuItem>
					<MenuItem value="salad" sx={CONTROL_VALUE_STYLE}>
						{t("TeamTimeline.cooking salad", "サラダ")}
					</MenuItem>
					<MenuItem value="dessert" sx={CONTROL_VALUE_STYLE}>
						{t("TeamTimeline.cooking dessert", "デザート・ドリンク")}
					</MenuItem>
				</Select>
			</Box>

			<Box
				sx={{
					display: "flex",
					alignItems: "flex-end",
					flexWrap: "wrap",
					gap: "6px",
				}}
			>
				<Box
					sx={{
						display: "flex",
						flexDirection: "column",
						gap: "2px",
						width: "72px",
					}}
				>
					<Typography sx={CONTROL_LABEL_STYLE}>
						{t("TeamTimeline.simulation days", "集計期間")}
					</Typography>
					<Select
						value={simulationDays}
						onChange={handleSimulationDaysChange}
						data-testid="simulation-days-select"
						size="small"
						sx={{
							width: COMPACT_CONTROL_WIDTH,
							height: "20px",
							"& .MuiSelect-select": {
								...CONTROL_VALUE_STYLE,
								py: "1px",
								pl: "5px",
								pr: "18px !important",
							},
							"& .MuiSelect-icon": {
								right: "2px",
								fontSize: "18px",
							},
						}}
					>
						{[1, 2, 3, 4, 5, 6, 7].map((day) => (
							<MenuItem key={day} value={day} sx={CONTROL_VALUE_STYLE}>
								{t("TeamTimeline.days unit", "{{count}}日", { count: day })}
							</MenuItem>
						))}
					</Select>
				</Box>

				<Box
					sx={{
						display: "flex",
						flexDirection: "column",
						gap: "2px",
						width: "72px",
					}}
				>
					<Typography sx={CONTROL_LABEL_STYLE}>
						{t("TeamTimeline.start day of week", "開始曜日")}
					</Typography>
					<Select
						value={displayedStartDayOfWeek}
						onChange={handleStartDayOfWeekChange}
						disabled={isStartDayOfWeekLocked}
						data-testid="start-day-of-week-select"
						size="small"
						sx={{
							width: COMPACT_CONTROL_WIDTH,
							height: "20px",
							"& .MuiSelect-select": {
								...CONTROL_VALUE_STYLE,
								py: "1px",
								pl: "5px",
								pr: "18px !important",
							},
							"& .MuiSelect-icon": {
								right: "2px",
								fontSize: "18px",
							},
						}}
					>
						{WEEKDAY_SELECT_ORDER.map((weekday) => (
							<MenuItem key={weekday} value={weekday} sx={CONTROL_VALUE_STYLE}>
								{t(
									getWeekdayLabelKey(weekday),
									getWeekdayDefaultLabel(weekday),
								)}
							</MenuItem>
						))}
					</Select>
				</Box>

				{onInitialSnorlaxEPChange && (
					<Box
						sx={{
							display: "flex",
							flexDirection: "column",
							gap: "2px",
							width: "104px",
						}}
					>
						<Typography sx={CONTROL_LABEL_STYLE}>
							{t("TeamTimeline.initial snorlax ep", "開始時EP")}
						</Typography>
						<TextField
							type="text"
							value={initialSnorlaxEP}
							onChange={handleInitialSnorlaxEPChange}
							size="small"
							data-testid="initial-snorlax-ep-input"
							title={t(
								"TeamTimeline.initial snorlax ep note",
								"週の途中から残りの日数を計算するとき、現在のカビゴンエナジーを入力してください。ねむけパワーとランクアップ報酬の起点になります。週初めから計算する場合は0のままにしてください。",
							)}
							sx={{
								width: "104px",
								"& .MuiInputBase-root": {
									borderRadius: COMPACT_CONTROL_RADIUS,
									height: "20px",
								},
								"& input": {
									...CONTROL_VALUE_STYLE,
									color: "#303030",
									px: "6px",
									py: "2px",
								},
							}}
							inputProps={{
								inputMode: "numeric",
								"aria-label": t("TeamTimeline.initial snorlax ep", "開始時EP"),
							}}
						/>
					</Box>
				)}

				{onStartTimeMinutesChange && (
					<Box
						sx={{
							display: "flex",
							flexDirection: "column",
							gap: "2px",
							width: "92px",
						}}
					>
						<Typography sx={CONTROL_LABEL_STYLE}>
							{t("TeamTimeline.start time", "開始時刻")}
						</Typography>
						<TextField
							type="time"
							value={
								normalizedStartTimeMinutes === null
									? ""
									: formatTime(normalizedStartTimeMinutes)
							}
							onChange={handleStartTimeChange}
							size="small"
							data-testid="start-time-input"
							title={t(
								"TeamTimeline.start time note",
								"一日の途中（例: 夜21時）から残りの日数を計算するとき、開始時刻を入力してください。初日はその時刻より前の活動・料理を行わず、最初のリサーチはその夜の就寝で発生します。空欄では一日の始まりから計算します。AM4:00を一日の始まりとし、0〜3時台はその日の深夜として扱います。",
							)}
							sx={{
								width: "92px",
								"& .MuiInputBase-root": {
									borderRadius: COMPACT_CONTROL_RADIUS,
									height: "20px",
								},
								"& input": {
									...CONTROL_VALUE_STYLE,
									color: "#303030",
									px: "6px",
									py: "2px",
								},
							}}
							inputProps={{
								"aria-label": t("TeamTimeline.start time", "開始時刻"),
							}}
						/>
					</Box>
				)}

				<Box
					sx={{
						display: "flex",
						flexDirection: "column",
						gap: "2px",
						width: "72px",
					}}
				>
					<Typography sx={CONTROL_LABEL_STYLE}>試行回数</Typography>
					<Select
						value={multiTrialCount}
						onChange={handleTrialCountChange}
						data-testid="trial-count-select"
						size="small"
						sx={{
							width: COMPACT_CONTROL_WIDTH,
							height: "20px",
							"& .MuiSelect-select": {
								...CONTROL_VALUE_STYLE,
								py: "1px",
								pl: "5px",
								pr: "18px !important",
							},
							"& .MuiSelect-icon": {
								right: "2px",
								fontSize: "18px",
							},
						}}
					>
						{TRIAL_COUNT_OPTIONS.map((count) => (
							<MenuItem key={count} value={count} sx={CONTROL_VALUE_STYLE}>
								{count.toLocaleString()}
							</MenuItem>
						))}
					</Select>
				</Box>

				<Box
					sx={{
						display: "flex",
						flexDirection: "column",
						gap: "2px",
						width: "76px",
					}}
				>
					<FormControlLabel
						sx={{ m: 0, gap: "1px" }}
						labelPlacement="end"
						control={
							<Checkbox
								checked={seedMode === "fixed"}
								onChange={handleSeedModeToggle}
								size="small"
								sx={{
									p: 0,
									color: "#9e9e9e",
									"&.Mui-checked": { color: "#62d540" },
								}}
							/>
						}
						label={
							<Typography sx={CONTROL_LABEL_STYLE}>
								{t("TeamTimeline.seed fixed", "シード値")}
							</Typography>
						}
					/>
					<TextField
						type="number"
						value={seed}
						onChange={handleSeedInputChange}
						disabled={seedMode === "random"}
						size="small"
						sx={{
							width: "63px",
							"& .MuiInputBase-root": {
								borderRadius: COMPACT_CONTROL_RADIUS,
								height: "20px",
							},
							"& input": {
								...CONTROL_LABEL_STYLE,
								color: "#303030",
								px: "6px",
								py: "2px",
							},
						}}
						inputProps={{ min: 0, step: 1 }}
					/>
				</Box>

				<Button
					variant="contained"
					onClick={onRunSimulation}
					disabled={isTeamEmpty}
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={simulationLoading ? clampedProgress : undefined}
					sx={{
						width: "136px",
						minWidth: "136px",
						height: "34px",
						borderRadius: "6px",
						fontSize: "12px",
						lineHeight: "15px",
						fontWeight: 700,
						color: "#fff",
						position: "relative",
						overflow: "hidden",
						background: simulationLoading
							? PROGRESS_TRACK_BACKGROUND
							: "#3c8af8",
						transition: "none",
						"&::before": {
							content: '""',
							position: "absolute",
							left: 0,
							top: 0,
							bottom: 0,
							width: simulationLoading ? `${clampedProgress}%` : "100%",
							background: "linear-gradient(180deg, #4e8ce8 0%, #176eee 100%)",
							transition:
								simulationLoading && clampedProgress > 0
									? "width 140ms linear"
									: "none",
							zIndex: 0,
						},
						"& .button-label": {
							position: "relative",
							zIndex: 1,
							whiteSpace: "nowrap",
						},
						"&.Mui-disabled": {
							color: "#fff",
							background: "#93afe3",
							opacity: 1,
						},
						"&.Mui-disabled::before": {
							width: simulationLoading ? `${clampedProgress}%` : "100%",
						},
					}}
				>
					<span className="button-label">
						{t("TeamTimeline.run simulation", "シミュレーション")}
					</span>
				</Button>
			</Box>
		</Box>
	);
};

export default SimulationControls;
