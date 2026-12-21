# OCI ARM64 Always Free Target

This Terraform configuration defines the initial private ARM64 VM target for RADARMatrix.

## Important: review before apply

- Target shape is fixed at `VM.Standard.A1.Flex`, 2 OCPUs and 12 GB RAM.
- This is intended to fit OCI's documented Always Free A1 allowance; confirm the Always Free eligibility badge and current account usage in the OCI Console before applying.
- It creates a VCN, Internet Gateway, route table, subnet with an ephemeral public IP for outbound-only connectivity, and a security list with **no ingress rules**.
- It does not create a public desktop, public SSH endpoint, public database, or public MCP endpoint.
- It assigns an ephemeral public IP for outbound package downloads and an outbound private tunnel. The security list has no ingress rules and the host firewall denies inbound traffic, so application ports are not reachable directly from the Internet.
- The first availability domain is selected automatically. If A1 capacity is unavailable there, choose a different domain explicitly after checking the tenancy.
- The Ubuntu ARM64 image OCID is region-specific. Select an Ubuntu 24.04 ARM64 image labelled Always Free eligible in the OCI Console.
- Review the plan and resource limits before applying. Terraform state contains infrastructure metadata and must be stored securely.

## Prerequisites

1. Create an OCI Free Tier account: https://www.oracle.com/africa/cloud/free/
2. Choose the home region carefully; Always Free compute is tied to it.
3. Create an API signing key in OCI and configure the OCI CLI/SDK credentials in `~/.oci/config`.
4. Create a founder-controlled SSH key pair. Supply only the public key to Terraform.
5. Verify that the A1 shape and Ubuntu ARM64 image are Always Free eligible.
6. Verify total boot/block-volume allocation stays inside the current Always Free quota.

## Prepare

```bash
cd infra/oci-arm64
cp terraform.tfvars.example terraform.tfvars
chmod 600 terraform.tfvars
terraform init
terraform fmt -check
terraform validate
terraform plan
```

Review every resource and confirm the shape, memory, image, home region, compartment, network and storage are eligible before applying.

## Access and next implementation

The VM receives an ephemeral public IP for outbound connectivity, but it has no ingress security-list rules and UFW denies inbound traffic. It is not remotely reachable through SSH or application ports by default. Use OCI browser-based serial console/Cloud Shell for bootstrap, then establish an outbound Cloudflare Tunnel or owner-controlled private overlay and verify the Matrix TOTP gateway before routing desktop or IDE traffic.

Do not add a broad public SSH rule to make initial setup convenient. If bootstrap requires SSH, add a temporary rule limited to the operator's current public IP, use key-only authentication, and remove it once the private route is working.

## ARM64 workloads

The host is ARM64. Use multi-architecture container images and validate every image manifest. x86-only native dependencies and binary extensions may need replacement or emulation and should not be assumed compatible.

## Current status

This is infrastructure-as-code only. It has not been run against an OCI tenancy. No VM, network, SSH key, tunnel or persistent storage has been provisioned by this repository change.
