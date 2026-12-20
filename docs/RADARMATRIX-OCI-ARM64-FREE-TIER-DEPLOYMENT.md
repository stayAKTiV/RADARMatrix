# RADARMatrix Cloud Host — OCI Always Free ARM64 Target

Target provider: Oracle Cloud Infrastructure (OCI) Always Free  
Target shape: `VM.Standard.A1.Flex`, 2 OCPUs, 12 GB RAM  
Target OS: Ubuntu 24.04 ARM64  
Initial purpose: private Matrix API, agent orchestration, cloud Linux desktop, remote IDE and persistent workspace

## Why OCI first

OCI currently documents an Always Free Ampere A1 allowance equivalent to 2 OCPUs and 12 GB RAM, plus 200 GB Always Free block volume storage. This is the strongest no-monthly-compute-cost ARM64 target identified for this project.

Official references:
- https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm
- https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier.htm
- https://www.oracle.com/africa/cloud/free/

Important conditions:
- Free compute is provisioned in the tenancy's selected home region.
- Capacity is not guaranteed; an "out of host capacity" error may require waiting or another availability domain.
- Oracle may reclaim idle Always Free compute instances under its published utilization policy.
- Most sign-ups require a phone number and credit card for identity verification. The card is not charged for eligible Always Free usage unless the account is upgraded or paid resources are used.
- The free allowance is 2 OCPUs and 12 GB RAM in total across eligible A1 instances. Do not exceed it.
- Choose the home region carefully. Prefer the closest available OCI region with A1 capacity; latency from Abuja and available A1 capacity must be checked during account setup.
- Free-tier eligibility and capacity must be rechecked in the OCI Console before creating the VM.

## Resource plan

Use one A1 Flex VM initially:
- 2 OCPUs / 12 GB RAM
- Ubuntu 24.04 ARM64
- 100 GB boot volume initially; remain within the 200 GB free block-volume allowance.
- Docker Engine and Compose.
- Matrix API, private reverse proxy, durable queue/database, cloud-desktop GUI and code-server.
- Separate encrypted backup destination, preferably object storage within free allowance where eligible.
- No GPU. Do not plan to run large local LLMs on this host. Small quantized models may be tested, but hosted/local inference must be selected according to actual memory and latency measurements.

## Private networking

- Do not expose desktop, IDE terminal, database, Ollama, Redis or MCP ports directly to the public Internet.
- Bootstrap access should use an owner-controlled private route (OCI Console/Cloud Shell, SSH with a founder-held key, or a private overlay network).
- Once the Matrix-authenticated desktop gateway is implemented and verified, route browser access through the private domain and the Matrix TOTP session.
- Prefer outbound Cloudflare Tunnel or a private overlay to avoid opening public application ports.
- Keep ingress closed by default. If temporary SSH ingress is required, restrict it to the operator's current public IP, use key-only authentication, and remove the rule after private access is verified.
- Do not re-enable Cloudflare Access as the primary login gate unless the owner explicitly changes the decision; the intended interactive login is Matrix's own TOTP gate.
- Keep cloud provider console recovery available independently from the Matrix app.

## Provisioning sequence

1. Owner creates an OCI Free Tier tenancy and selects a home region.
2. Verify the tenancy exposes `VM.Standard.A1.Flex` as Always Free eligible and check current capacity.
3. Provision Ubuntu 24.04 ARM64 with no more than 2 OCPUs / 12 GB RAM and within the storage allowance.
4. Apply the repository's Terraform configuration after filling local, non-committed variables and verifying the plan.
5. Configure private ingress, firewall, SSH keys and recovery access.
6. Install Docker and the Matrix services.
7. Restore or create encrypted persistent volumes and test backup.
8. Configure the outbound private tunnel and verify the Matrix TOTP gateway before enabling browser desktop access.
9. Verify GUI, IDE, queue, model router, project adapters and recovery from an iPhone browser.
10. Record cost, utilization and provider health in Matrix.

## Capacity boundary

A 2-OCPU / 12-GB ARM VM is suitable as an initial private control plane and modest graphical desktop. It is not a high-performance multi-user workstation, GPU host or unlimited LLM inference server. Keep heavy builds, media transcoding and larger model inference as optional offloaded workers when needed.

## Not yet provisioned

This document defines the selected target only. No OCI tenancy, VM, public IP, SSH key, tunnel, storage volume or service has been created by this commit.
