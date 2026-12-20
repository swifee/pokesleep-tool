import {
	Box,
	Button,
	MenuItem,
	Select,
	TextField,
	Typography,
} from "@mui/material";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
	applyQuickSimPattern,
	deleteQuickSimPattern,
	loadQuickSimPatterns,
	type QuickSimPattern,
	renameQuickSimPattern,
	saveQuickSimPattern,
} from "../utils/QuickSimPatternStorage";

/**
 * 自動シミュの名前付きパターン（メンバー・起用率と条件一式）の
 * 保存・読み込み・名前変更・削除を行うパネル。
 * 読み込み時は設定を復元してページを再読み込みし、全画面へ反映する。
 */
export default function QuickSimPatternPanel() {
	const { t } = useTranslation();
	const [patterns, setPatterns] = useState<QuickSimPattern[]>(() =>
		loadQuickSimPatterns(),
	);
	const [selectedId, setSelectedId] = useState<string>("");
	const [nameInput, setNameInput] = useState("");
	const selected = patterns.find((p) => p.id === selectedId) ?? null;

	const refresh = (selectId?: string) => {
		const next = loadQuickSimPatterns();
		setPatterns(next);
		if (selectId !== undefined) {
			setSelectedId(selectId);
		}
	};

	const handleSave = () => {
		const name = nameInput.trim();
		if (name === "") {
			return;
		}
		const pattern = saveQuickSimPattern(name);
		setNameInput("");
		refresh(pattern.id);
	};

	const handleLoad = () => {
		if (selected === null) {
			return;
		}
		if (
			!window.confirm(
				t(
					"TeamTimeline.quick pattern load confirm",
					"パターン「{{name}}」を読み込みます。現在のメンバーと条件は置き換えられます。よろしいですか？",
					{ name: selected.name },
				),
			)
		) {
			return;
		}
		applyQuickSimPattern(selected);
		window.location.reload();
	};

	const handleRename = () => {
		if (selected === null) {
			return;
		}
		const name = window.prompt(
			t("TeamTimeline.quick pattern rename prompt", "新しい名前"),
			selected.name,
		);
		if (name === null || name.trim() === "") {
			return;
		}
		renameQuickSimPattern(selected.id, name);
		refresh(selected.id);
	};

	const handleDelete = () => {
		if (selected === null) {
			return;
		}
		if (
			!window.confirm(
				t(
					"TeamTimeline.quick pattern delete confirm",
					"パターン「{{name}}」を削除します。よろしいですか？",
					{ name: selected.name },
				),
			)
		) {
			return;
		}
		deleteQuickSimPattern(selected.id);
		refresh("");
	};

	return (
		<Box sx={{ mb: 1 }} data-testid="quick-sim-pattern-panel">
			<Typography
				sx={{
					fontSize: "14px",
					fontWeight: 700,
					lineHeight: "18px",
					letterSpacing: "0.4px",
					mb: "4px",
				}}
			>
				{t("TeamTimeline.quick pattern title", "名前付きパターン")}
			</Typography>
			<Box
				sx={{
					display: "flex",
					gap: "6px",
					flexWrap: "wrap",
					alignItems: "center",
				}}
			>
				<Select
					size="small"
					value={selectedId}
					displayEmpty
					onChange={(e) => setSelectedId(e.target.value)}
					sx={{ minWidth: 180, fontSize: "13px" }}
					data-testid="quick-sim-pattern-select"
				>
					<MenuItem value="">
						{t("TeamTimeline.quick pattern none", "パターンを選択")}
					</MenuItem>
					{patterns.map((pattern) => (
						<MenuItem key={pattern.id} value={pattern.id}>
							{pattern.name}
						</MenuItem>
					))}
				</Select>
				<Button
					size="small"
					variant="outlined"
					disabled={selected === null}
					onClick={handleLoad}
					data-testid="quick-sim-pattern-load"
				>
					{t("TeamTimeline.quick pattern load", "読み込む")}
				</Button>
				<Button
					size="small"
					variant="text"
					disabled={selected === null}
					onClick={handleRename}
					data-testid="quick-sim-pattern-rename"
				>
					{t("TeamTimeline.quick pattern rename", "名前変更")}
				</Button>
				<Button
					size="small"
					variant="text"
					color="error"
					disabled={selected === null}
					onClick={handleDelete}
					data-testid="quick-sim-pattern-delete"
				>
					{t("TeamTimeline.quick pattern delete", "削除")}
				</Button>
			</Box>
			<Box
				sx={{
					display: "flex",
					gap: "6px",
					flexWrap: "wrap",
					alignItems: "center",
					mt: "6px",
				}}
			>
				<TextField
					size="small"
					value={nameInput}
					onChange={(e) => setNameInput(e.target.value)}
					placeholder={t(
						"TeamTimeline.quick pattern name placeholder",
						"パターン名（例: ホリデー2026 サラダ氷×3）",
					)}
					sx={{ minWidth: 240 }}
					inputProps={{
						"data-testid": "quick-sim-pattern-name",
						style: { fontSize: "13px" },
					}}
				/>
				<Button
					size="small"
					variant="outlined"
					disabled={nameInput.trim() === ""}
					onClick={handleSave}
					data-testid="quick-sim-pattern-save"
				>
					{t("TeamTimeline.quick pattern save", "現在の設定を保存")}
				</Button>
			</Box>
			<Typography
				variant="body2"
				sx={{ color: "#666", mt: "4px", fontSize: "12px" }}
			>
				{t(
					"TeamTimeline.quick pattern note",
					"メンバー・起用率と条件（フィールド、イベント、好みのきのみ、料理、初期食材など）をまとめて保存します。同じ名前で保存すると上書きします。",
				)}
			</Typography>
		</Box>
	);
}
