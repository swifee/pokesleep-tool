import { fileURLToPath } from "node:url";
import { createApp } from "./src/app.js";

const port = Number(process.env.PORT ?? 3002);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
	console.error(`invalid PORT: ${process.env.PORT}`);
	process.exit(1);
}
const host = process.env.HOST ?? "127.0.0.1";
const dbPath =
	process.env.DB_PATH ??
	fileURLToPath(new URL("./data/pokesleep.db", import.meta.url));
const agentToken = process.env.AGENT_TOKEN ?? "";

const { server, close } = createApp({ dbPath, agentToken });

server.listen(port, host, () => {
	console.log(`pokesleep-tool server listening on http://${host}:${port}`);
	console.log(`database: ${dbPath}`);
	if (!agentToken) {
		console.log("AGENT_TOKEN is not set; agent API returns 503");
	}
});

for (const signal of ["SIGINT", "SIGTERM"]) {
	process.on(signal, () => {
		close().then(() => process.exit(0));
	});
}
