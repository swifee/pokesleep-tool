/// <reference types="vite/client" />

interface ImportMetaEnv {
	/** Set to "1" at build time to enable the self-hosted server sync. */
	readonly VITE_SERVER_SYNC?: string;
}
