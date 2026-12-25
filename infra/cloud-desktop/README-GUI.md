# RADARMatrix Cloud Linux Desktop (GUI)

This is the graphical Linux desktop layer that complements the existing code-server service. It uses the LinuxServer Webtop Ubuntu XFCE image, which publishes a full browser-streamed Linux desktop and supports both x86-64 and ARM64 hosts.

It is a **Linux desktop container hosted on a persistent cloud VM**, not a full virtual machine. The cloud VM supplies the Linux kernel and host resources; the desktop container supplies the isolated userland, XFCE session, browser and desktop applications. If a workload requires its own kernel, systemd as PID 1, kernel modules, nested virtualization or Raspberry Pi hardware peripherals, provision a dedicated VM or physical ARM64 Raspberry Pi instead.

## What this adds

- Full graphical XFCE desktop in a modern browser.
- Persistent desktop home at `/config` (browser profile, settings and user-installed applications).
- Shared `/workspace` volume with the existing RADARMatrix code-server service.
- ARM64 and x86-64 image support through the upstream multi-platform image.
- 1 GB shared memory for browser and desktop workloads.
- Localhost-only port binding. No public VNC/noVNC port is opened by this Compose file.
- No Docker socket, privileged container mode, host filesystem mount or host device passthrough.

## Prerequisites

1. A persistent Ubuntu cloud VM with Docker Engine and the Compose plugin. The VM itself must be provisioned and kept running; Render's static web service is not a Linux VM.
2. The `radarmatrix-internal` Docker network.
3. The existing named workspace volume `radarmatrix-cloud-desktop-workspace`, created by `infra/cloud-desktop/docker-compose.yml`.
4. Private operator access by SSH or Tailscale for first boot. Do not expose the GUI port directly to the Internet.
5. A verified Matrix TOTP-authenticated reverse-proxy route before enabling convenient public browser access. The TOTP gate in the Matrix Console must not be assumed to protect this separate desktop port until the proxy integration is implemented and tested.

## Start

Start the cloud server and the existing code-server stack first. Then:

```bash
cd RADARMatrix
cp infra/cloud-desktop/.env.gui.example infra/cloud-desktop/.env.gui
chmod 600 infra/cloud-desktop/.env.gui

docker compose --env-file infra/cloud-desktop/.env.gui \
  -f infra/cloud-desktop/docker-compose.gui.yml config

docker compose --env-file infra/cloud-desktop/.env.gui \
  -f infra/cloud-desktop/docker-compose.gui.yml up -d

docker compose --env-file infra/cloud-desktop/.env.gui \
  -f infra/cloud-desktop/docker-compose.gui.yml ps
```

The GUI listens on the VM's loopback interface at port 3001. From a trusted workstation, create an SSH tunnel:

```bash
ssh -N -L 3001:127.0.0.1:3001 USER@SERVER
```

Then open `https://127.0.0.1:3001` and accept the upstream image's self-signed certificate for this private tunnel session. The upstream desktop image does not enable authentication by default. The loopback binding and SSH tunnel are therefore mandatory until a proper authenticated gateway is in front of it.

## Shared workspace

The GUI and code-server mount the same named workspace volume:

- GUI desktop: `/workspace`
- code-server: `/workspace`

A file created or edited in one service is therefore available to the other. Keep project checkouts under this shared directory. The GUI home volume is separate so desktop settings and browser data survive container recreation.

## ARM64 / Raspberry Pi compatibility

The upstream Webtop image publishes ARM64 and x86-64 variants. Docker selects the host architecture when pulling the multi-platform image. This provides an ARM64-compatible Linux desktop userland on a native ARM64 cloud host or Raspberry Pi-class host.

This is not a claim that a Raspberry Pi OS virtual machine has been provisioned. A native Raspberry Pi OS image, GPIO, camera, USB peripherals and other hardware-specific features require a real supported ARM64 host and explicit device access. No host devices are passed through by this stack.

## Security boundary

The desktop contains a terminal and permits user-level administrative operations inside its container. Treat anyone who can access the desktop as an operator with control over the shared workspace. Keep it private, isolate it from production data, do not mount `/var/run/docker.sock`, and do not expose port 3001 directly.

The initial private SSH tunnel is a bootstrap path, not the final user experience. The final Matrix Console integration must proxy the GUI through the same TOTP session boundary, enforce operator identity, and audit desktop session start/stop events. Verify this end-to-end before enabling public access.

## Persistence and recovery

Back up both named volumes:

- `radarmatrix-cloud-desktop-gui-home`
- `radarmatrix-cloud-desktop-workspace`

Use the existing backup/restore scripts and verify an actual restore to clean volumes. A successful container restart is not a backup test.

## Verification checklist

- [ ] Cloud VM provisioned and architecture recorded (`amd64` or `arm64`).
- [ ] Existing runtime and internal Docker network healthy.
- [ ] Existing code-server stack healthy.
- [ ] GUI container healthy and accessible through SSH/Tailscale only.
- [ ] Browser profile and desktop settings survive recreation.
- [ ] Workspace file created in GUI appears in code-server and vice versa.
- [ ] Real terminal process executes inside the desktop container.
- [ ] Backup and restore of both volumes passes.
- [ ] Matrix TOTP reverse-proxy integration is implemented and tested before public GUI access.
- [ ] Mobile Safari/iPhone interaction, keyboard, clipboard, resize and reconnect are tested.
