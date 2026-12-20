import { fireEvent, render, screen } from "@testing-library/react";
import type React from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

afterEach(() => {
	vi.unstubAllEnvs();
	vi.resetModules();
	localStorage.clear();
});

async function importDialog() {
	vi.stubEnv("VITE_SERVER_SYNC", "1");
	vi.resetModules();
	const mod = (await import("./ServerSyncDialog.js")) as unknown as {
		default: React.ComponentType<{
			open: boolean;
			onClose: () => void;
			onReload?: () => void;
		}>;
	};
	return mod.default;
}

describe("ServerSyncDialog", () => {
	test("while active, shows status and switches user only in the dialog", async () => {
		localStorage.setItem("PstSyncEnabled", "1");
		localStorage.setItem("PstSyncUser", "1");
		const ServerSyncDialog = await importDialog();
		render(<ServerSyncDialog open onClose={() => {}} />);

		// Both users are offered inside the dialog.
		expect(screen.getByRole("button", { name: "A" })).toBeTruthy();
		const mButton = screen.getByRole("button", { name: "M" });
		fireEvent.click(mButton);
		expect(localStorage.getItem("PstSyncUser")).toBe("2");
	});

	test("while inactive, offers enabling instead of switching", async () => {
		const ServerSyncDialog = await importDialog();
		render(<ServerSyncDialog open onClose={() => {}} />);
		expect(screen.getByRole("button", { name: "A" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "M" })).toBeTruthy();
		// No user has been selected yet.
		expect(localStorage.getItem("PstSyncUser")).toBeNull();
		expect(localStorage.getItem("PstSyncEnabled")).toBeNull();
	});
});
