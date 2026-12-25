import { fileURLToPath } from "node:url";
import { createApp, readAgentUserTokens } from "./src/app.js";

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
const agentUserTokens = readAgentUserTokens(process.env);
const scopedUserIds = Object.keys(agentUserTokens)
	.map(Number)
	.sort((a, b) => a - b);

const { server, close } = createApp({ dbPath, agentToken, agentUserTokens });

server.listen(port, host, () => {
	console.log(`pokesleep-tool server listening on http://${host}:${port}`);
	console.log(`database: ${dbPath}`);
	if (!agentToken && scopedUserIds.length === 0) {
		console.log(
			"AGENT_TOKEN / AGENT_TOKEN_USER_<id> is not set; agent API returns 503",
		);
	} else if (scopedUserIds.length > 0) {
		console.log(
			`scoped agent tokens enabled for users: ${scopedUserIds.join(", ")}`,
		);
	}
});

for (const signal of ["SIGINT", "SIGTERM"]) {
	process.on(signal, () => {
		close().then(() => process.exit(0));
	});
}
