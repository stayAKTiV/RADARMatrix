output "instance_id" {
  value = oci_core_instance.matrix.id
}

output "instance_state" {
  value = oci_core_instance.matrix.state
}

output "private_ip" {
  value = oci_core_instance.matrix.private_ip
}

output "architecture" {
  value = "ARM64 / OCI Ampere A1 Flex"
}

output "network_exposure" {
  value = "Ephemeral public IP is assigned for outbound-only connectivity. No ingress security-list rules; host firewall denies inbound. Use an owner-controlled private tunnel."
}
