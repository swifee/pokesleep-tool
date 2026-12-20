// @vitest-environment jsdom
import { createTheme, ThemeProvider } from "@mui/material";
import { fireEvent, render, screen } from "@testing-library/react";
import type React from "react";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	test,
	vi,
} from "vitest";

let IvCalcApp: React.ComponentType;

class ResizeObserverStub {
	observe() {}
	unobserve() {}
	disconnect() {}
}

beforeAll(async () => {
	// NumericInput がモジュール初期化時に window.matchMedia を参照するためスタブする
	Object.defineProperty(window, "matchMedia", {
		writable: true,
		configurable: true,
		value: vi.fn((query: string) => ({
			matches: false,
			media: query,
			onchange: null,
			addListener: vi.fn(),
			removeListener: vi.fn(),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			dispatchEvent: vi.fn(),
		})),
	});
	vi.stubGlobal("ResizeObserver", ResizeObserverStub);
	localStorage.clear();
	await import("../../i18n.js");
	const mod = (await import("./IvCalcApp.js")) as unknown as {
		default: React.ComponentType;
	};
	IvCalcApp = mod.default;
}, 20000);

afterAll(() => {
	vi.unstubAllGlobals();
});

afterEach(() => {
	localStorage.clear();
});

describe("IvCalcApp lazy initialization", () => {
	test("モジュール読込後・マウント前に書き込まれた PstStrenghParam をマウント時に読み込む", () => {
		// syncTimelineKv() がモジュール読込後に localStorage へ設定を書き込む流れを再現する
		localStorage.setItem("PstStrenghParam", JSON.stringify({ fieldBonus: 65 }));

		const { unmount } = render(
			<ThemeProvider theme={createTheme()}>
				<IvCalcApp />
			</ThemeProvider>,
		);
		fireEvent.click(screen.getByRole("tab", { name: "Strength" }));

		expect(screen.getByText("(65%)")).toBeTruthy();
		unmount();
	});
});
