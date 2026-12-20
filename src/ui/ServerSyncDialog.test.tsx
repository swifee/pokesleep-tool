import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

let ServerSyncDialog: React.ComponentType<{
	open: boolean;
	onClose: () => void;
	onReload?: () => void;
}>;

beforeAll(async () => {
	vi.stubEnv("VITE_SERVER_SYNC", "1");
	vi.resetModules();
	await import("../i18n.js");
	const mod = (await import("./ServerSyncDialog.js")) as unknown as {
		default: typeof ServerSyncDialog;
	};
	ServerSyncDialog = mod.default;
}, 15000);

afterAll(() => {
	vi.unstubAllEnvs();
});

afterEach(() => {
	vi.unstubAllGlobals();
	localStorage.clear();
});

describe("ServerSyncDialog", () => {
	test("while active without onReload, shows a single Close button", () => {
		localStorage.setItem("PstSyncEnabled", "1");
		localStorage.setItem("PstSyncUser", "1");
		const onClose = vi.fn();
		render(<ServerSyncDialog open onClose={onClose} />);

		// ダイアログ内で両ユーザーが表示され、Close ボタンが 1 つだけであること
		expect(screen.getByRole("button", { name: "A" })).toBeTruthy();
		const closeButtons = screen.getAllByRole("button", { name: "Close" });
		expect(closeButtons).toHaveLength(1);
		expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();

		fireEvent.click(closeButtons[0]);
		expect(onClose).toHaveBeenCalledTimes(1);

		const mButton = screen.getByRole("button", { name: "M" });
		fireEvent.click(mButton);
		expect(localStorage.getItem("PstSyncUser")).toBe("2");
	});

	test("while active with onReload, shows both Reload and Cancel buttons", () => {
		localStorage.setItem("PstSyncEnabled", "1");
		localStorage.setItem("PstSyncUser", "1");
		const onReload = vi.fn();
		const onClose = vi.fn();
		render(<ServerSyncDialog open onClose={onClose} onReload={onReload} />);

		const reloadButton = screen.getByRole("button", { name: "Reload" });
		const cancelButton = screen.getByRole("button", { name: "Cancel" });
		expect(reloadButton).toBeTruthy();
		expect(cancelButton).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Close" })).toBeNull();

		fireEvent.click(reloadButton);
		expect(onReload).toHaveBeenCalledTimes(1);
	});

	test("while inactive, shows a single Cancel button and offers enabling", () => {
		const onClose = vi.fn();
		render(<ServerSyncDialog open onClose={onClose} />);
		expect(screen.getByRole("button", { name: "A" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "M" })).toBeTruthy();
		const cancelButtons = screen.getAllByRole("button", { name: "Cancel" });
		expect(cancelButtons).toHaveLength(1);
		// ユーザーはまだ選択されていないこと
		expect(localStorage.getItem("PstSyncUser")).toBeNull();
		expect(localStorage.getItem("PstSyncEnabled")).toBeNull();

		fireEvent.click(cancelButtons[0]);
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	test("shows overwrite confirmation when server box is already initialized and resets on close", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: true,
				status: 200,
				json: async () => ({
					items: [{ id: "1", data: "existing" }],
					needsInit: false,
				}),
			})),
		);
		const onClose = vi.fn();
		const { rerender } = render(<ServerSyncDialog open onClose={onClose} />);

		fireEvent.click(screen.getByRole("button", { name: "A" }));
		await waitFor(() => {
			expect(
				screen.getByRole("button", { name: "Enable server sync" }),
			).toBeTruthy();
		});
		const cancelButton = screen.getByRole("button", { name: "Cancel" });
		expect(cancelButton).toBeTruthy();

		// キャンセルして開き直すと確認画面がリセットされユーザー選択画面に戻る
		fireEvent.click(cancelButton);
		expect(onClose).toHaveBeenCalledTimes(1);
		rerender(<ServerSyncDialog open={false} onClose={onClose} />);
		rerender(<ServerSyncDialog open onClose={onClose} />);
		expect(
			screen.queryByRole("button", { name: "Enable server sync" }),
		).toBeNull();
		expect(screen.getByRole("button", { name: "A" })).toBeTruthy();
		expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
	});
});
