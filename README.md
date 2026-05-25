# SageMaker Domain with Private S3 Access via VPC — Step-by-Step Guide

## Option 1: Through AWS Cloud Development Kit (CDK)

This project uses the AWS Cloud Development Kit (CDK) to define and deploy the necessary infrastructure. The CDK code is located in `lib/sagemaker-vpc-private-s3-stack.ts`.

## Step 1: Setup

* `npm install`   Install all the dependencies
* `aws configure`   Configure your AWS credentials (region: ap-northeast-2)
* `aws sts get-caller-identity`   Verify credentials are working

## Step 2: Deploy
* `cdk bootstrap aws://<ACCOUNT_ID>/<region>`   One-time setup per account/region
* `cdk deploy`  deploy the stack

The `cdk.json` file tells the CDK Toolkit how to execute your app.

## Useful commands

* `npm run build`   compile typescript to js
* `npm run watch`   watch for changes and compile
* `npm run test`    perform the jest unit tests
* `npx cdk deploy`  deploy this stack to your default AWS account/region
* `npx cdk diff`    compare deployed stack with current state
* `npx cdk synth`   emits the synthesized CloudFormation template

---

## Option 2: AWS Console

## Prerequisites
- An S3 bucket with public access disabled
- AWS Console access with permissions to create VPC resources, IAM roles, and SageMaker domains

---

## Step 1: Set Up Your VPC

1. Go to **VPC Console** → **Create VPC**
2. Configure:
   - **Resources**: VPC and more
   - **Name**: `sagemaker-vpc`
   - **IPv4 CIDR**: `10.0.0.0/16`
   - **Availability Zones**: 2
   - **Public subnets**: 2
   - **Private subnets**: 2
   - **NAT gateways**: None (add later if you need pip installs)
3. Create the VPC
4. Note your VPC ID, private subnet IDs, and private subnet route table IDs

---

## Step 2: Create the S3 Gateway VPC Endpoint

1. Go to **VPC Console** → **Endpoints** → **Create endpoint**
2. Configure:
   - **Name**: `sagemaker-s3-endpoint`
   - **Service category**: AWS services
   - **Service**: `com.amazonaws.<your-region>.s3` (choose **Gateway** type)
   - **VPC**: Select your VPC
   - **Route tables**: Select the route tables associated with your **private subnets**
   - **Policy**: Full access
3. Click **Create endpoint**
4. Verify: Go to your private subnet route table → **Routes** tab → confirm an entry with destination `pl-xxxxxxxx` (S3 prefix list) pointing to `vpce-xxxxxxxxx`

---

## Step 3: Create the SageMaker Security Group

1. Go to **VPC Console** → **Security Groups** → **Create security group**
2. Configure:
   - **Name**: `sagemaker-domain-sg`
   - **VPC**: Select your VPC
   - **Outbound rules**:
     - HTTPS (port 443) → Destination: **S3 prefix list** (`pl-xxxxxxxx`) — for S3 Gateway endpoint
     - HTTPS (port 443) → Destination: **Self** (this security group) — for Interface endpoints
   - **Inbound rules**: Leave empty for now
3. Click **Create**
4. After creation, edit the security group and add:
   - **Inbound rule**: All traffic → Source: **Self** (this security group) — self-referencing rule for Interface endpoints

---

## Step 4: Create Interface VPC Endpoints

Go to **VPC Console** → **Endpoints** → **Create endpoint** for each of the following. Use the same settings for all:
- **VPC**: Your VPC
- **Subnets**: Your private subnets
- **Security group**: `sagemaker-domain-sg`
- **Enable Private DNS**: ✅ Yes

Create these endpoints:

| # | Service |
|---|---------|
| 1 | `com.amazonaws.<region>.sagemaker.api` |
| 2 | `com.amazonaws.<region>.sagemaker.runtime` |
| 3 | `com.amazonaws.<region>.sts` |
| 4 | `com.amazonaws.<region>.logs` |
| 5 | `com.amazonaws.<region>.ecr.api` |
| 6 | `com.amazonaws.<region>.ecr.dkr` |

---

## Step 5: Create the IAM Execution Role

1. Go to **IAM Console** → **Roles** → **Create role**
2. **Trusted entity**: AWS service → SageMaker
3. Attach policies:
   - `AmazonSageMakerFullAccess`
   - Add an inline policy for your S3 bucket:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:ListBucket", "s3:DeleteObject"],
      "Resource": [
        "arn:aws:s3:::your-bucket-name",
        "arn:aws:s3:::your-bucket-name/*"
      ]
    }
  ]
}
```

4. Name it `SageMakerExecutionRole` and create

---

## Step 6: Create the SageMaker Domain

1. Go to **SageMaker Console** → **Admin configurations** → **Domains** → **Create domain**
2. Choose **Custom setup**
3. **Authentication**: IAM
4. **Execution role**: Select the role from Step 5 (or create new with S3 access to your bucket)
5. **Network configuration**:
   - **VPC**: Select your VPC
   - **Subnet(s)**: Select your **private subnets**
   - **Network access**: **VPC only**
   - **Security group(s)**: Select `sagemaker-domain-sg`
6. Complete the wizard and create the domain

---

## Step 7: Verify Connectivity

1. Open SageMaker Studio from your domain
2. Open a notebook and run:

```python
import boto3

s3 = boto3.client('s3')
response = s3.list_objects_v2(Bucket='your-bucket-name')
print(response['Contents'])
```

If you get a timeout, force path-style addressing as a workaround:

```python
s3 = boto3.client('s3', config=boto3.session.Config(s3={'addressing_style': 'path'}))
```

---

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| Timeout connecting to S3 | S3 Gateway endpoint not associated with correct route table | Verify the private subnet's route table has the `pl-xxxxxxxx` → `vpce-xxx` route |
| Timeout connecting to S3 (route exists) | Security group blocking outbound to S3 | Add outbound HTTPS (443) to S3 prefix list |
| Notebook stuck on loading | Missing Interface endpoints | Add all endpoints from Step 4 |
| `AccessDenied` error | Execution role missing S3 permissions | Update the IAM role's inline policy |

---

## Key Concepts

- **Gateway endpoints** (S3, DynamoDB): Route-table-based, no security group attached. Your instance's outbound SG rules must allow traffic to the S3 prefix list.
- **Interface endpoints** (all others): ENI-based, have their own security group. The self-referencing rule allows instance ↔ endpoint communication.
- **VPC-only mode**: Ensures all SageMaker traffic stays within the VPC — no internet access unless you add a NAT Gateway.

