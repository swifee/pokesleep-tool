/**
 * 自動シミュの名前付きパターン保存。
 *
 * パターンはメンバー・起用率だけでなく、その条件（フィールド、イベント、
 * 好みのきのみ、料理、初期食材、鍋容量、キャンチケ等）を復元できるよう、
 * 自動シミュが参照する設定キー一式のスナップショットとして保存する。
 * 保存先キー自体がサーバー同期（KV）の対象なので、同期有効時は端末間で
 * 共有され、エージェントAPI（KV）からも読み書きできる。
 * 同期が無効なビルドでもローカル保存として使える。
 */
export const STORAGE_KEY_QUICK_SIM_PATTERNS =
	"PstTeamTimelineQuickSimPatternsV1";

/**
 * パターンに含める設定キー。
 * - QuickSimV1: メンバー・起用率・起用方法
 * - QuickSimInitialIngredients: 自動シミュ用の初期食材
 * - CookingSettings: 料理カテゴリ、レシピレベル、鍋容量など
 * - Config: フィールド、期間、開始曜日、リサーチ報酬設定など
 * - BonusSettings: イベント、好みのきのみ、フィールドボーナスなど
 * - Slots: 時間帯（就寝・起床・食事）
 * - TrialCount / SeedMode: 試行回数とシード
 * - QuickSimOptimizerV1: 最適化の探索設定（初期食材上限・最適化目的）
 * - PstStrenghParam: キャンチケ等の個体値計算機側パラメータ
 */
export const QUICK_SIM_PATTERN_SETTING_KEYS: readonly string[] = [
	"PstTeamTimelineQuickSimV1",
	"PstTeamTimelineQuickSimInitialIngredients",
	"PstTeamTimelineCookingSettings",
	"PstTeamTimelineConfig",
	"PstTeamTimelineBonusSettings",
	"PstTeamTimelineSlots",
	"PstTeamTimelineTrialCount",
	"PstTeamTimelineSeedMode",
	"PstTeamTimelineQuickSimOptimizerV1",
	"PstStrenghParam",
];

export interface QuickSimPattern {
	id: string;
	name: string;
	createdAt: string;
	updatedAt: string;
	/** 設定キー → localStorage の生の値 */
	entries: Record<string, string>;
}

interface QuickSimPatternStore {
	patterns: QuickSimPattern[];
}

function isPattern(value: unknown): value is QuickSimPattern {
	if (!value || typeof value !== "object") {
		return false;
	}
	const candidate = value as Partial<QuickSimPattern>;
	return (
		typeof candidate.id === "string" &&
		typeof candidate.name === "string" &&
		typeof candidate.entries === "object" &&
		candidate.entries !== null &&
		Object.values(candidate.entries).every((v) => typeof v === "string")
	);
}

/** 保存済みパターン一覧を読み込む（未保存・破損時は空） */
export function loadQuickSimPatterns(): QuickSimPattern[] {
	try {
		const raw = localStorage.getItem(STORAGE_KEY_QUICK_SIM_PATTERNS);
		if (!raw) {
			return [];
		}
		const parsed = JSON.parse(raw) as Partial<QuickSimPatternStore>;
		if (!Array.isArray(parsed.patterns)) {
			return [];
		}
		return parsed.patterns.filter(isPattern);
	} catch {
		return [];
	}
}

function saveQuickSimPatterns(patterns: QuickSimPattern[]): void {
	const store: QuickSimPatternStore = { patterns };
	localStorage.setItem(STORAGE_KEY_QUICK_SIM_PATTERNS, JSON.stringify(store));
}

/** 現在の設定一式をスナップショットとして取り出す */
export function captureQuickSimPatternEntries(): Record<string, string> {
	const entries: Record<string, string> = {};
	for (const key of QUICK_SIM_PATTERN_SETTING_KEYS) {
		const value = localStorage.getItem(key);
		if (value !== null) {
			entries[key] = value;
		}
	}
	return entries;
}

function newPatternId(): string {
	return `pattern-${Date.now().toString(36)}-${Math.random()
		.toString(36)
		.slice(2, 8)}`;
}

/**
 * 現在の設定を名前付きパターンとして保存する。
 * 同じ名前のパターンがあれば上書きする。
 */
export function saveQuickSimPattern(name: string): QuickSimPattern {
	const trimmed = name.trim();
	const now = new Date().toISOString();
	const patterns = loadQuickSimPatterns();
	const existing = patterns.find((p) => p.name === trimmed);
	const pattern: QuickSimPattern = existing
		? {
				...existing,
				updatedAt: now,
				entries: captureQuickSimPatternEntries(),
			}
		: {
				id: newPatternId(),
				name: trimmed,
				createdAt: now,
				updatedAt: now,
				entries: captureQuickSimPatternEntries(),
			};
	saveQuickSimPatterns(
		existing
			? patterns.map((p) => (p.id === pattern.id ? pattern : p))
			: [...patterns, pattern],
	);
	return pattern;
}

/** パターンの名前を変更する */
export function renameQuickSimPattern(id: string, name: string): void {
	const trimmed = name.trim();
	if (trimmed === "") {
		return;
	}
	saveQuickSimPatterns(
		loadQuickSimPatterns().map((p) =>
			p.id === id
				? { ...p, name: trimmed, updatedAt: new Date().toISOString() }
				: p,
		),
	);
}

/** パターンを削除する */
export function deleteQuickSimPattern(id: string): void {
	saveQuickSimPatterns(loadQuickSimPatterns().filter((p) => p.id !== id));
}

/**
 * パターンの設定一式を localStorage へ復元する。
 * パターンに含まれない設定キーは削除し、保存時の状態に戻す。
 * 呼び出し側は復元後にページを再読み込みして全画面へ反映すること。
 */
export function applyQuickSimPattern(pattern: QuickSimPattern): void {
	for (const key of QUICK_SIM_PATTERN_SETTING_KEYS) {
		const value = pattern.entries[key];
		if (value === undefined) {
			localStorage.removeItem(key);
		} else {
			localStorage.setItem(key, value);
		}
	}
}
