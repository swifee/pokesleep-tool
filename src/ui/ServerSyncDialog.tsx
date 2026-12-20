import { Button, Dialog, DialogActions, DialogContent } from "@mui/material";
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
 * サーバー同期に関する操作（状態確認、端末での有効化とユーザー選択、
 * ユーザー切替、無効化）をまとめて扱うダイアログ。
 * ユーザー切替は誤操作を避けるためメニューではなくこのダイアログ内のみに配置する。
 *
 * 有効化時にサーバー側のボックスが既に初期化されている場合、ローカルのボックスが
 * 上書きされるため確認ダイアログを挟む。有効化後はページをリロードし、
 * 起動時に初回同期を実行する。
 */
const ServerSyncDialog = React.memo(
	({
		open,
		onClose,
		onReload,
	}: {
		open: boolean;
		onClose: () => void;
		/** 同期有効時（ボックス画面）に表示する再読み込みアクション。 */
		onReload?: () => void;
	}) => {
		const { t } = useTranslation();
		const { userId, setUserId } = useSyncUser();
		const [pendingUser, setPendingUser] = React.useState<SyncUserId | null>(
			null,
		);
		const [error, setError] = React.useState(false);

		// ダイアログが閉じられたら一時的な確認・エラー状態をリセットする
		React.useEffect(() => {
			if (!open) {
				setPendingUser(null);
				setError(false);
			}
		}, [open]);

		const handleClose = React.useCallback(() => {
			setPendingUser(null);
			setError(false);
			onClose();
		}, [onClose]);

		const enable = React.useCallback((targetUserId: SyncUserId) => {
			enableServerSync(targetUserId);
			window.location.reload();
		}, []);

		const chooseUser = React.useCallback(
			async (targetUserId: SyncUserId) => {
				setError(false);
				try {
					if (await isServerBoxInitialized(targetUserId)) {
						setPendingUser(targetUserId);
					} else {
						enable(targetUserId);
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
					onClose={handleClose}
				/>
			);
		}

		if (isServerSyncActive()) {
			const activeMessage = (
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
			);
			if (onReload !== undefined) {
				return (
					<ConfirmDialog
						open={open}
						message={activeMessage}
						okLabel={t("reload")}
						okColor="primary"
						okContained
						onOk={onReload}
						onClose={handleClose}
					/>
				);
			}
			if (!open) {
				return null;
			}
			return (
				<Dialog open={open} onClose={handleClose}>
					<DialogContent style={{ paddingBottom: 0 }}>
						{activeMessage}
					</DialogContent>
					<DialogActions>
						<Button onClick={handleClose} color="primary" autoFocus>
							{t("close")}
						</Button>
					</DialogActions>
				</Dialog>
			);
		}

		if (!open) {
			return null;
		}
		return (
			<Dialog open={open} onClose={handleClose}>
				<DialogContent style={{ paddingBottom: 0 }}>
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
				</DialogContent>
				<DialogActions>
					<Button onClick={handleClose} color="primary" autoFocus>
						{t("cancel")}
					</Button>
				</DialogActions>
			</Dialog>
		);
	},
);

export default ServerSyncDialog;
