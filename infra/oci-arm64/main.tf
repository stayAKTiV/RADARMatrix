provider "oci" {
  tenancy_ocid     = var.tenancy_ocid
  user_ocid        = var.user_ocid
  fingerprint      = var.fingerprint
  private_key_path = var.private_key_path
  region           = var.region
}

data "oci_identity_availability_domains" "ads" {
  compartment_id = var.tenancy_ocid
}

resource "oci_core_vcn" "matrix" {
  compartment_id = var.compartment_ocid
  display_name   = "radarmatrix-private-vcn"
  cidr_blocks    = [var.vcn_cidr]
  dns_label      = "radarmatrix"
}

resource "oci_core_internet_gateway" "matrix" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.matrix.id
  display_name   = "radarmatrix-internet-gateway"
  enabled        = true
}

resource "oci_core_route_table" "matrix" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.matrix.id
  display_name   = "radarmatrix-outbound-route-table"

  route_rules {
    destination       = "0.0.0.0/0"
    destination_type  = "CIDR_BLOCK"
    network_entity_id = oci_core_internet_gateway.matrix.id
  }
}

resource "oci_core_security_list" "matrix" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.matrix.id
  display_name   = "radarmatrix-deny-ingress"

  # No ingress rules by design. Add only a temporary founder-IP SSH rule
  # after review if private bootstrap access requires it.
  egress_security_rules {
    destination = "0.0.0.0/0"
    protocol    = "all"
    stateless   = false
  }
}

resource "oci_core_subnet" "matrix" {
  compartment_id             = var.compartment_ocid
  vcn_id                     = oci_core_vcn.matrix.id
  display_name               = "radarmatrix-outbound-only-subnet"
  cidr_block                 = var.subnet_cidr
  route_table_id             = oci_core_route_table.matrix.id
  security_list_ids          = [oci_core_security_list.matrix.id]
  prohibit_public_ip_on_vnic = false
  dns_label                  = "matrix"
}

resource "oci_core_instance" "matrix" {
  availability_domain = data.oci_identity_availability_domains.ads.availability_domains[0].name
  compartment_id      = var.compartment_ocid
  display_name        = var.instance_display_name
  shape               = "VM.Standard.A1.Flex"

  shape_config {
    ocpus         = 2
    memory_in_gbs = 12
  }

  create_vnic_details {
    subnet_id        = oci_core_subnet.matrix.id
    assign_public_ip = true
    hostname_label   = "radarmatrix"
  }

  source_details {
    source_type             = "image"
    source_id               = var.ubuntu_arm64_image_ocid
    boot_volume_size_in_gbs = var.boot_volume_size_gb
  }

  metadata = {
    user_data = base64encode(templatefile("${path.module}/cloud-init.yaml.tftpl", {
      ssh_public_key = var.ssh_public_key
    }))
  }

  preserve_boot_volume = true

  freeform_tags = {
    project     = "RADARMatrix"
    environment = "private"
    owner       = "REM"
    cost_tier   = "always-free-target"
  }
}
