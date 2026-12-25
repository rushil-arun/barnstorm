#!/usr/bin/env bash
# deploy/server.sh stop|start|status|logs|allow-my-ip. Stopped = only disk and IP are billed. The link never changes.
set -euo pipefail
cd "$(dirname "$0")"
j() { node -p "JSON.parse(require('fs').readFileSync('state.json')).$1"; }
A="aws --region $(j region)"
case "${1:-}" in
  stop) $A ec2 stop-instances --instance-ids "$(j instance)" --query 'StoppingInstances[0].CurrentState.Name' --output text ;;
  start) $A ec2 start-instances --instance-ids "$(j instance)" --query 'StartingInstances[0].CurrentState.Name' --output text; $A ec2 wait instance-running --instance-ids "$(j instance)"; echo "https://$(j host)" ;;
  status) $A ec2 describe-instances --instance-ids "$(j instance)" --query 'Reservations[0].Instances[0].State.Name' --output text; curl -fsS -m 5 "https://$(j host)/healthz" || true ;;
  logs) ssh -i ~/.ssh/barnstorm_ed25519 ubuntu@"$(j ip)" 'journalctl -u barnstorm -n 80 --no-pager' ;;
  allow-my-ip) $A ec2 authorize-security-group-ingress --group-id "$(j sg)" --protocol tcp --port 22 --cidr "$(curl -fsS https://checkip.amazonaws.com)/32" >/dev/null && echo ok ;;
  *) sed -n 2p "$0"; exit 1 ;;
esac
