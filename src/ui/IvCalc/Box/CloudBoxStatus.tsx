import BackupIcon from "@mui/icons-material/Backup";
import CloudIcon from "@mui/icons-material/Cloud";
import CloudDoneIcon from "@mui/icons-material/CloudDone";
import CloudOffIcon from "@mui/icons-material/CloudOff";
import { IconButton } from "@mui/material";
import React from "react";
import { useTranslation } from "react-i18next";
import type { SaveStatus } from "../../../util/Box/SaveTracker";
import {
	isServerSyncActive,
	SERVER_SYNC_ENABLED,
} from "../../../util/ServerSync";
import ServerSyncDialog from "../../ServerSyncDialog";

/**
 * Shows the status of saving the box to the sync server. All connection
 * operations (enable/disable, switching between the two family users)
 * live in the dialog this opens, not on the button itself.
 */
const CloudBoxStatus = React.memo(
	({ status, onReload }: { status: SaveStatus; onReload: () => void }) => {
		const { t } = useTranslation();
		const [dialogOpen, setDialogOpen] = React.useState(false);
		if (!SERVER_SYNC_ENABLED) {
			return null;
		}

		const icon = !isServerSyncActive() ? (
			<CloudOffIcon />
		) : status === "saving" ? (
			<BackupIcon titleAccess={t("box saving")} />
		) : status === "saved" ? (
			<CloudDoneIcon titleAccess={t("box saved")} />
		) : (
			<CloudIcon />
		);
		return (
			<>
				<IconButton
					onClick={() => setDialogOpen(true)}
					size="small"
					sx={{ color: "white", marginRight: "0.3rem" }}
					title={t("server sync")}
				>
					{icon}
				</IconButton>
				<ServerSyncDialog
					open={dialogOpen}
					onClose={() => setDialogOpen(false)}
					onReload={onReload}
				/>
			</>
		);
	},
);

export default CloudBoxStatus;
