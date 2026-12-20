import { fireEvent, render, screen } from "@testing-library/react";
import type React from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

afterEach(() => {
	vi.unstubAllEnvs();
	vi.resetModules();
	localStorage.clear();
});

async function importToolBar() {
	vi.resetModules();
	const mod = (await import("./ToolBar.js")) as unknown as {
		default: React.ComponentType<{
			app: string;
			onAppChange: () => void;
			onAppConfigChange: () => void;
		}>;
	};
	return mod.default;
}

function openMenu() {
	fireEvent.click(screen.getByRole("button", { name: "actions" }));
}

describe("ToolBar server sync menu", () => {
	test("menu has a single server sync item and no direct user switch", async () => {
		vi.stubEnv("VITE_SERVER_SYNC", "1");
		localStorage.setItem("PstSyncEnabled", "1");
		localStorage.setItem("PstSyncUser", "1");
		const ToolBar = await importToolBar();
		render(
			<ToolBar
				app="IvCalc"
				onAppChange={() => {}}
				onAppConfigChange={() => {}}
			/>,
		);
		openMenu();
		expect(screen.getByText("Server sync")).toBeTruthy();
		// No direct A/M switching entries in the menu.
		expect(screen.queryByText("A")).toBeNull();
		expect(screen.queryByText("M")).toBeNull();
		expect(screen.queryByText("Disable server sync")).toBeNull();

		// The single item opens the dialog, where switching lives.
		fireEvent.click(screen.getByText("Server sync"));
		expect(screen.getByRole("button", { name: "M" })).toBeTruthy();
	}, 15000);

	test("no server sync item when the build has sync disabled", async () => {
		vi.stubEnv("VITE_SERVER_SYNC", "");
		const ToolBar = await importToolBar();
		render(
			<ToolBar
				app="IvCalc"
				onAppChange={() => {}}
				onAppConfigChange={() => {}}
			/>,
		);
		openMenu();
		expect(screen.queryByText("Server sync")).toBeNull();
	}, 15000);
});
