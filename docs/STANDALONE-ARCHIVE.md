# Standalone builds (paused)

The native Tauri application, standalone release workflows, installer and signing scripts and their dedicated tests are preserved in the `archive/standalone-builds` branch at commit `53c46c15a80e157ec8dc9523a1a1da449be02552`.

The main branch distributes the application through Docker, and separately builds the remote-control companion and website. The native shell and dedicated standalone release tooling are not part of the active source tree.

The Linux server bundle builder and its inputs (including systemd packaging), packaged-server smoke checks, shared desktop/browser integration and protocol code, and shared runtime product identity remain on main because they are used by the current application or its Docker build. Standalone-only packaging metadata and the Tauri CLI (including its platform-specific optional packages) are retained on the archive branch rather than installed on main. The identity check prevents these standalone packaging dependencies from returning.

To resume standalone development, use the archive branch as a starting point and selectively integrate current main changes. Restore the archived standalone tooling and workflows with appropriate testing; do not merge the older branch wholesale or assume its SDK is up to date.
