import { Button } from "@mui/material";
import React from "react";
import { useTranslation } from "react-i18next";
import {
	disableServerSync,
	enableServerSync,
	isServerBoxInitialized,
	isServerSyncActive,
	SYNC_USER_IDS,
	SYNC_USER_NAMES,
	type SyncUserId,
} from "../util/ServerSync";
import { useSyncUser } from "./common/Hook";
import ConfirmDialog from "./Dialog/ConfirmDialog";

/**
 * Single dialog for all server-sync connection operations: status,
 * opting this device in (pick a user), switching users, and opting out.
 * Switching users is rarely done, so it lives only inside this dialog
 * rather than in menus, to avoid accidental switches.
 *
 * When opting in, if the server box is already initialized, enabling
 * overwrites this device's local box, so an extra confirmation is shown
 * first. On enable the page reloads and the initial sync runs during
 * startup.
 */
const ServerSyncDialog = React.memo(
	({
		open,
		onClose,
		onReload,
	}: {
		open: boolean;
		onClose: () => void;
		/** Shown as the OK action while sync is active (box screen). */
		onReload?: () => void;
	}) => {
		const { t } = useTranslation();
		const { userId, setUserId } = useSyncUser();
		const [pendingUser, setPendingUser] = React.useState<SyncUserId | null>(
			null,
		);
		const [error, setError] = React.useState(false);

		const enable = React.useCallback((userId: SyncUserId) => {
			enableServerSync(userId);
			window.location.reload();
		}, []);

		const chooseUser = React.useCallback(
			async (userId: SyncUserId) => {
				setError(false);
				try {
					if (await isServerBoxInitialized(userId)) {
						setPendingUser(userId);
					} else {
						enable(userId);
					}
				} catch {
					setError(true);
				}
			},
			[enable],
		);

		if (pendingUser !== null) {
			return (
				<ConfirmDialog
					open={open}
					message={<p>{t("server sync overwrite confirm")}</p>}
					okLabel={t("enable server sync")}
					okColor="primary"
					okContained
					onOk={() => enable(pendingUser)}
					onClose={() => {
						setPendingUser(null);
						onClose();
					}}
				/>
			);
		}

		if (isServerSyncActive()) {
			return (
				<ConfirmDialog
					open={open}
					message={
						<>
							<p>{t("box synced notice")}</p>
							<p>
								{t("server sync current user", {
									user: SYNC_USER_NAMES[userId],
								})}
							</p>
							<p>
								{SYNC_USER_IDS.map((id) => (
									<Button
										key={id}
										variant={id === userId ? "contained" : "outlined"}
										size="small"
										sx={{ marginRight: "0.5rem" }}
										onClick={() => {
											if (id !== userId) {
												setUserId(id);
											}
										}}
									>
										{SYNC_USER_NAMES[id]}
									</Button>
								))}
							</p>
							<p>
								<Button size="small" onClick={disableServerSync}>
									{t("disable server sync")}
								</Button>
							</p>
						</>
					}
					okLabel={onReload ? t("reload") : t("close")}
					okColor="primary"
					okContained={Boolean(onReload)}
					onOk={onReload ?? onClose}
					onClose={onClose}
				/>
			);
		}

		return (
			<ConfirmDialog
				open={open}
				message={
					<>
						<p>{t("server sync enable notice")}</p>
						{error && <p>{t("server sync unavailable")}</p>}
						<p>
							{SYNC_USER_IDS.map((id) => (
								<Button
									key={id}
									variant="outlined"
									size="small"
									sx={{ marginRight: "0.5rem" }}
									onClick={() => {
										void chooseUser(id);
									}}
								>
									{SYNC_USER_NAMES[id]}
								</Button>
							))}
						</p>
					</>
				}
				okLabel={t("cancel")}
				okColor="primary"
				onOk={onClose}
				onClose={onClose}
			/>
		);
	},
);

export default ServerSyncDialog;
