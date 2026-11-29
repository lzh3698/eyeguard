resource "aws_security_group_rule" "public" {
  type        = "ingress"
  cidr_blocks = ["0.0.0.0/0"]
  from_port   = 22
  to_port     = 22
  protocol    = "tcp"
}

resource "aws_s3_bucket" "public" {
  bucket = "example-public-bucket"
  acl    = "public-read"
}

resource "aws_s3_bucket_server_side_encryption_configuration" "disabled" {
  bucket = "example-public-bucket"
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}
