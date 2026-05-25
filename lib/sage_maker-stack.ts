import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as sagemaker from 'aws-cdk-lib/aws-sagemaker';

// ============================================================
// USER CONFIGURATION — Set these values before deploying
// ============================================================
const CONFIG = {
  projectPrefix: 'myproject',                            // Prefix for all resource names and tag value
  region: 'ap-northeast-2',                              // AWS region to deploy to
  s3BucketArn: 'arn:aws:s3:::bucket_name',         // Your S3 bucket ARN
  vpcCidr: '10.0.0.0/16',                               // VPC CIDR range
  publicSubnet1Cidr: '10.0.0.0/24',                     // Public subnet AZ1
  publicSubnet2Cidr: '10.0.1.0/24',                     // Public subnet AZ2
  privateSubnet1Cidr: '10.0.2.0/24',                    // Private subnet AZ1
  privateSubnet2Cidr: '10.0.3.0/24',                    // Private subnet AZ2
};
// ============================================================

export class SagemakerVpcStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, {
      ...props,
      env: { region: CONFIG.region },
    });

    const prefix = CONFIG.projectPrefix;

    // Tag all resources in this stack
    cdk.Tags.of(this).add('Project', prefix);

    // VPC
    const vpc = new ec2.Vpc(this, 'Vpc', {
      vpcName: `${prefix}-vpc`,
      ipAddresses: ec2.IpAddresses.cidr(CONFIG.vpcCidr),
      maxAzs: 2,
      subnetConfiguration: [
        { name: `${prefix}-public`, subnetType: ec2.SubnetType.PUBLIC, cidrMask: Number(CONFIG.publicSubnet1Cidr.split('/')[1]) },
        { name: `${prefix}-private`, subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: Number(CONFIG.privateSubnet1Cidr.split('/')[1]) },
      ],
    });

    // S3 Gateway Endpoint
    vpc.addGatewayEndpoint('S3Gateway', {
      service: ec2.GatewayVpcEndpointAwsService.S3,
      subnets: [{ subnetType: ec2.SubnetType.PRIVATE_ISOLATED }],
    });

    // Security group
    const sg = new ec2.SecurityGroup(this, 'SG', {
      vpc,
      securityGroupName: `${prefix}-sagemaker-sg`,
      description: `${prefix} SageMaker Domain security group`,
      allowAllOutbound: false,
    });

    sg.addEgressRule(ec2.Peer.anyIpv4(), ec2.Port.HTTPS, 'HTTPS outbound');
    sg.addEgressRule(sg, ec2.Port.HTTPS, 'Interface endpoints');
    sg.addIngressRule(sg, ec2.Port.allTraffic(), 'Self-referencing for Interface endpoints');

    // Interface endpoints
    const endpoints = [
      { id: 'SageMakerApi', service: ec2.InterfaceVpcEndpointAwsService.SAGEMAKER_API },
      { id: 'SageMakerRuntime', service: ec2.InterfaceVpcEndpointAwsService.SAGEMAKER_RUNTIME },
      { id: 'STS', service: ec2.InterfaceVpcEndpointAwsService.STS },
      { id: 'CloudWatchLogs', service: ec2.InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS },
      { id: 'ECRApi', service: ec2.InterfaceVpcEndpointAwsService.ECR },
      { id: 'ECRDocker', service: ec2.InterfaceVpcEndpointAwsService.ECR_DOCKER },
    ];

    for (const ep of endpoints) {
      vpc.addInterfaceEndpoint(ep.id, {
        service: ep.service,
        subnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
        securityGroups: [sg],
        privateDnsEnabled: true,
      });
    }

    // Execution role
    const executionRole = new iam.Role(this, 'ExecutionRole', {
      roleName: `${prefix}-sagemaker-execution-role`,
      assumedBy: new iam.ServicePrincipal('sagemaker.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('AmazonSageMakerFullAccess'),
      ],
      inlinePolicies: {
        S3Access: new iam.PolicyDocument({
          statements: [new iam.PolicyStatement({
            actions: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject', 's3:ListBucket'],
            resources: [CONFIG.s3BucketArn, `${CONFIG.s3BucketArn}/*`],
          })],
        }),
      },
    });

    // SageMaker Domain
    const domain = new sagemaker.CfnDomain(this, 'Domain', {
      authMode: 'IAM',
      domainName: `${prefix}-sagemaker-domain`,
      vpcId: vpc.vpcId,
      subnetIds: vpc.selectSubnets({ subnetType: ec2.SubnetType.PRIVATE_ISOLATED }).subnetIds,
      appNetworkAccessType: 'VpcOnly',
      defaultUserSettings: {
        executionRole: executionRole.roleArn,
        securityGroups: [sg.securityGroupId],
      },
    });

    new sagemaker.CfnUserProfile(this, 'UserProfile', {
      domainId: domain.attrDomainId,
      userProfileName: `${prefix}-default-user`,
    });

    // Outputs
    new cdk.CfnOutput(this, 'DomainId', { value: domain.attrDomainId });
    new cdk.CfnOutput(this, 'VpcId', { value: vpc.vpcId });
    new cdk.CfnOutput(this, 'ExecutionRoleArn', { value: executionRole.roleArn });
  }

  private getS3PrefixListId(prefix: string): string {
    return cdk.Fn.ref(
      new ec2.CfnPrefixList(this, 'S3PrefixList', {
        prefixListName: `${prefix}-s3-prefix-list`,
        addressFamily: 'IPv4',
        entries: [],
      }).attrPrefixListId
    );
  }
}
