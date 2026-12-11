#!/usr/bin/env bash
set -euo pipefail

# Build, Tag, and Push Docker Images to Private Amazon ECR Repositories
# Prerequisites:
#   - AWS CLI configured (e.g., AWS Learner Lab credentials or EC2 LabInstanceProfile)
#   - Private ECR repositories created: it-ticketing-backend, it-ticketing-frontend
#
# Usage:
#   AWS_REGION=ap-southeast-1 IMAGE_TAG=v1 ./scripts/push-ecr.sh

AWS_REGION="${AWS_REGION:-ap-southeast-1}"
IMAGE_TAG="${IMAGE_TAG:-v1}"
BACKEND_REPO="${BACKEND_REPO:-it-ticketing-backend}"
FRONTEND_REPO="${FRONTEND_REPO:-it-ticketing-frontend}"
PLATFORM="${PLATFORM:-linux/amd64}"

AWS_ACCOUNT_ID="${AWS_ACCOUNT_ID:-$(aws sts get-caller-identity --query Account --output text)}"
ECR_REGISTRY="${AWS_ACCOUNT_ID}.dkr.ecr.${AWS_REGION}.amazonaws.com"

echo "============================================================"
echo "Pushing container images to Amazon ECR"
echo "Registry: ${ECR_REGISTRY}"
echo "Tag:      ${IMAGE_TAG}"
echo "Platform: ${PLATFORM}"
echo "============================================================"

echo "--- Step 1: Authenticate Docker with Amazon ECR ---"
aws ecr get-login-password --region "${AWS_REGION}" | \
  docker login --username AWS --password-stdin "${ECR_REGISTRY}"

echo "--- Step 2: Build and push backend image ---"
docker build --platform "${PLATFORM}" -t "${BACKEND_REPO}:${IMAGE_TAG}" ./backend
docker tag "${BACKEND_REPO}:${IMAGE_TAG}" "${ECR_REGISTRY}/${BACKEND_REPO}:${IMAGE_TAG}"
docker push "${ECR_REGISTRY}/${BACKEND_REPO}:${IMAGE_TAG}"

echo "--- Step 3: Build and push frontend image ---"
docker build --platform "${PLATFORM}" -t "${FRONTEND_REPO}:${IMAGE_TAG}" ./frontend
docker tag "${FRONTEND_REPO}:${IMAGE_TAG}" "${ECR_REGISTRY}/${FRONTEND_REPO}:${IMAGE_TAG}"
docker push "${ECR_REGISTRY}/${FRONTEND_REPO}:${IMAGE_TAG}"

echo "============================================================"
echo "Push complete! Set these values in .env on your EC2 instance:"
echo "BACKEND_IMAGE=${ECR_REGISTRY}/${BACKEND_REPO}:${IMAGE_TAG}"
echo "FRONTEND_IMAGE=${ECR_REGISTRY}/${FRONTEND_REPO}:${IMAGE_TAG}"
echo "============================================================"
