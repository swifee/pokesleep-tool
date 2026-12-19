import BackupIcon from "@mui/icons-material/Backup";
import CloudIcon from "@mui/icons-material/Cloud";
import CloudDoneIcon from "@mui/icons-material/CloudDone";
import { Button, IconButton } from "@mui/material";
import React from "react";
import { useTranslation } from "react-i18next";
import type { SaveStatus } from "../../../util/Box/SaveTracker";
import { SYNC_USER_IDS, SYNC_USER_NAMES } from "../../../util/ServerSync";
import { useSyncUser } from "../../common/Hook";
import ConfirmDialog from "../../Dialog/ConfirmDialog";

/**
 * Shows the status of saving the box to the sync server, and lets the
 * user switch between the two family users (no authentication).
 */
const CloudBoxStatus = React.memo(
	({ status, onReload }: { status: SaveStatus; onReload: () => void }) => {
		const { t } = useTranslation();
		const { userId, setUserId } = useSyncUser();
		const [noticeOpen, setNoticeOpen] = React.useState(false);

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
