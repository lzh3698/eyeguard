resource "aws_security_group_rule" "private" {
  type        = "ingress"
  cidr_blocks = ["10.0.0.0/8"]
  from_port   = 443
  to_port     = 443
  protocol    = "tcp"
}

resource "aws_s3_bucket_server_side_encryption_configuration" "secure" {
  bucket = "example-private-bucket"
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}
