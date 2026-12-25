#!/usr/bin/env bash
# Creates ONE dedicated game server. Everything it makes is tagged/named "barnstorm"; nothing else in the account is touched.
set -euo pipefail
cd "$(dirname "$0")"
REGION=${REGION:-us-west-2} TYPE=${TYPE:-t4g.small} NAME=barnstorm KEY="$HOME/.ssh/barnstorm_ed25519" STATE=state.json
[ -f "$STATE" ] && { echo "Already provisioned (deploy/$STATE exists)"; exit 0; }
aws() { command aws --region "$REGION" --output text "$@"; }
[ "$(aws ec2 describe-instances --filters Name=tag:Name,Values=$NAME Name=instance-state-name,Values=pending,running,stopping,stopped --query 'length(Reservations[])')" = 0 ] || { echo "A $NAME instance already exists in $REGION"; exit 1; }
[ -f "$KEY" ] || ssh-keygen -q -t ed25519 -N '' -C $NAME -f "$KEY"
aws ec2 describe-key-pairs --key-names $NAME >/dev/null 2>&1 || aws ec2 import-key-pair --key-name $NAME --public-key-material "fileb://$KEY.pub" >/dev/null
MYIP=$(curl -fsS https://checkip.amazonaws.com)
VPC=$(aws ec2 describe-vpcs --filters Name=is-default,Values=true --query 'Vpcs[0].VpcId')
[ "$VPC" != None ] || { echo "No default VPC in $REGION"; exit 1; }
SG=$(aws ec2 describe-security-groups --filters Name=group-name,Values=$NAME Name=vpc-id,Values="$VPC" --query 'SecurityGroups[0].GroupId')
if [ "$SG" = None ]; then
  SG=$(aws ec2 create-security-group --group-name $NAME --description "Barnstorm game server" --vpc-id "$VPC" --query GroupId)
  aws ec2 authorize-security-group-ingress --group-id "$SG" --ip-permissions \
    "IpProtocol=tcp,FromPort=22,ToPort=22,IpRanges=[{CidrIp=$MYIP/32,Description=ssh}]" \
    'IpProtocol=tcp,FromPort=80,ToPort=80,IpRanges=[{CidrIp=0.0.0.0/0}]' 'IpProtocol=tcp,FromPort=443,ToPort=443,IpRanges=[{CidrIp=0.0.0.0/0}]' \
    'IpProtocol=udp,FromPort=7777,ToPort=7777,IpRanges=[{CidrIp=0.0.0.0/0,Description=game}]' >/dev/null
fi
AMI=$(aws ssm get-parameter --name /aws/service/canonical/ubuntu/server/24.04/stable/current/arm64/hvm/ebs-gp3/ami-id --query Parameter.Value)
# Standard credits: the CPU can never run up a surprise bill.
ID=$(aws ec2 run-instances --image-id "$AMI" --instance-type "$TYPE" --key-name $NAME --security-group-ids "$SG" --credit-specification CpuCredits=standard \
  --metadata-options HttpTokens=required --block-device-mappings 'DeviceName=/dev/sda1,Ebs={VolumeSize=12,VolumeType=gp3,Encrypted=true}' \
  --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=$NAME}]" "ResourceType=volume,Tags=[{Key=Name,Value=$NAME}]" --query 'Instances[0].InstanceId')
aws ec2 wait instance-running --instance-ids "$ID"
EIP=$(aws ec2 allocate-address --domain vpc --tag-specifications "ResourceType=elastic-ip,Tags=[{Key=Name,Value=$NAME}]" --query AllocationId)
aws ec2 associate-address --instance-id "$ID" --allocation-id "$EIP" >/dev/null
IP=$(aws ec2 describe-addresses --allocation-ids "$EIP" --query 'Addresses[0].PublicIp')
printf '{"region":"%s","instance":"%s","sg":"%s","eip":"%s","ip":"%s","host":"%s.sslip.io"}\n' "$REGION" "$ID" "$SG" "$EIP" "$IP" "${IP//./-}" > "$STATE"
echo "Created $ID at $IP"
