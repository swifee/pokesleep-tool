import { render } from "@testing-library/react";
import type React from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

afterEach(() => {
	vi.unstubAllEnvs();
	vi.resetModules();
});

describe("CloudBoxStatus", () => {
	test("renders nothing when server sync is disabled (default)", async () => {
		vi.stubEnv("VITE_SERVER_SYNC", "");
		vi.resetModules();
		const mod = (await import("./CloudBoxStatus.js")) as unknown as {
			default: React.ComponentType<{
				status: "idle";
				onReload: () => void;
			}>;
		};
		const CloudBoxStatus = mod.default;
		const { container } = render(
			<CloudBoxStatus status="idle" onReload={() => {}} />,
		);
		expect(container.childElementCount).toBe(0);
	}, 15000);

	test("shows the user switch when server sync is enabled", async () => {
		vi.stubEnv("VITE_SERVER_SYNC", "1");
		vi.resetModules();
		const mod = (await import("./CloudBoxStatus.js")) as unknown as {
			default: React.ComponentType<{
				status: "idle";
				onReload: () => void;
			}>;
		};
		const CloudBoxStatus = mod.default;
		const { container } = render(
			<CloudBoxStatus status="idle" onReload={() => {}} />,
		);
		expect(container.childElementCount).toBeGreaterThan(0);
	}, 15000);
});
