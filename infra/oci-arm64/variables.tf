variable "tenancy_ocid" { type = string }
variable "user_ocid" { type = string }
variable "fingerprint" { type = string }
variable "private_key_path" { type = string }
variable "region" { type = string }
variable "compartment_ocid" { type = string }

variable "ubuntu_arm64_image_ocid" {
  description = "Ubuntu 24.04 ARM64 image OCID for the selected OCI region; verify Always Free eligibility in the OCI Console."
  type        = string
}

variable "ssh_public_key" {
  description = "Founder-controlled SSH public key. Never put a private key in Terraform variables or Git."
  type        = string
}

variable "instance_display_name" {
  type    = string
  default = "radarmatrix-private-arm64"
}

variable "vcn_cidr" {
  type    = string
  default = "10.42.0.0/16"
}

variable "subnet_cidr" {
  type    = string
  default = "10.42.10.0/24"
}

variable "boot_volume_size_gb" {
  description = "Keep total OCI Always Free block volume usage within the current tenancy allowance."
  type        = number
  default     = 100
  validation {
    condition     = var.boot_volume_size_gb >= 50 && var.boot_volume_size_gb <= 200
    error_message = "Boot volume must be between 50 and 200 GB; verify total tenancy storage usage before apply."
  }
}
