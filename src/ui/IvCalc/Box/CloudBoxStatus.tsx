import BackupIcon from "@mui/icons-material/Backup";
import CloudIcon from "@mui/icons-material/Cloud";
import CloudDoneIcon from "@mui/icons-material/CloudDone";
import CloudOffIcon from "@mui/icons-material/CloudOff";
import { Button, IconButton } from "@mui/material";
import React from "react";
import { useTranslation } from "react-i18next";
import type { SaveStatus } from "../../../util/Box/SaveTracker";
import {
	disableServerSync,
	isServerSyncActive,
	SERVER_SYNC_ENABLED,
	SYNC_USER_IDS,
	SYNC_USER_NAMES,
} from "../../../util/ServerSync";
import { useSyncUser } from "../../common/Hook";
import ConfirmDialog from "../../Dialog/ConfirmDialog";
import ServerSyncDialog from "../../ServerSyncDialog";

/**
 * Shows the status of saving the box to the sync server, and lets the
 * user switch between the two family users (no authentication).
 */
const CloudBoxStatus = React.memo(
	({ status, onReload }: { status: SaveStatus; onReload: () => void }) => {
		const { t } = useTranslation();
		const { userId, setUserId } = useSyncUser();
		const [noticeOpen, setNoticeOpen] = React.useState(false);
		if (!SERVER_SYNC_ENABLED) {
			return null;
		}
		if (!isServerSyncActive()) {
			return (
				<>
					<IconButton
						onClick={() => setNoticeOpen(true)}
						size="small"
						sx={{ color: "white", marginRight: "0.3rem" }}
						title={t("enable server sync")}
					>
						<CloudOffIcon />
					</IconButton>
					<ServerSyncDialog
						open={noticeOpen}
						onClose={() => setNoticeOpen(false)}
					/>
				</>
			);
		}

		const icon =
			status === "saving" ? (
				<BackupIcon titleAccess={t("box saving")} />
			) : status === "saved" ? (
				<CloudDoneIcon titleAccess={t("box saved")} />
			) : (
				<CloudIcon />
			);
		return (
			<>
				<IconButton
					onClick={() => setNoticeOpen(true)}
					size="small"
					sx={{ color: "white", marginRight: "0.3rem" }}
				>
					{icon}
				</IconButton>
				<ConfirmDialog
					open={noticeOpen}
					message={
						<>
							<p>{t("box synced notice")}</p>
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
					okLabel={t("reload")}
					okColor="primary"
					okContained
					onOk={onReload}
					onClose={() => setNoticeOpen(false)}
				/>
			</>
		);
	},
);

export default CloudBoxStatus;
