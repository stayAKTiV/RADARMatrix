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
  value = "No public IP and no ingress security-list rules. Use an owner-controlled private access route."
}
