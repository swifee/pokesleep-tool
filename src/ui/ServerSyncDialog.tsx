import { Button } from "@mui/material";
import React from "react";
import { useTranslation } from "react-i18next";
import {
	enableServerSync,
	isServerBoxInitialized,
	SYNC_USER_IDS,
	SYNC_USER_NAMES,
	type SyncUserId,
} from "../util/ServerSync";
import ConfirmDialog from "./Dialog/ConfirmDialog";

/**
 * Dialog to opt this device in to server sync: pick a user, then enable.
 * If the server box is already initialized, enabling overwrites this
 * device's local box, so an extra confirmation is shown first. On enable
 * the page reloads and the initial sync runs during startup.
 */
const ServerSyncDialog = React.memo(
	({ open, onClose }: { open: boolean; onClose: () => void }) => {
		const { t } = useTranslation();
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
