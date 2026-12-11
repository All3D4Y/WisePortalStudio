#!/usr/bin/env bash
set -euo pipefail

ROOT="/data/new-neo-scenario-editor"
mkdir -p "$ROOT/ssl" "$ROOT/logs" "$ROOT/data" "$ROOT/cache"

# 1. Dedicated self-signed TLS cert (never touches Call Infra Portal certs)
if [ ! -f "$ROOT/ssl/studio.crt" ] || [ ! -f "$ROOT/ssl/studio.key" ]; then
  openssl req -x509 -nodes -days 3650 -newkey rsa:2048 \
    -keyout "$ROOT/ssl/studio.key" \
    -out "$ROOT/ssl/studio.crt" \
    -subj "/CN=10.62.130.240/O=WISE IVR Studio" \
    -addext "subjectAltName=IP:10.62.130.240,DNS:localhost"
  chmod 600 "$ROOT/ssl/studio.key"
  chmod 644 "$ROOT/ssl/studio.crt"
  echo "TLS_CERT_CREATED"
else
  echo "TLS_CERT_EXISTS"
fi

# 2. SELinux contexts strictly scoped to /data/new-neo-scenario-editor + port 9444
if command -v semanage >/dev/null 2>&1; then
  if ! semanage port -l | grep -w http_port_t | grep -qw 9444; then
    semanage port -a -t http_port_t -p tcp 9444
    echo "SELINUX_PORT_9444_ADDED"
  else
    echo "SELINUX_PORT_9444_OK"
  fi
  semanage fcontext -a -t bin_t "${ROOT}/backend/.venv/bin(/.*)?" 2>/dev/null || \
    semanage fcontext -m -t bin_t "${ROOT}/backend/.venv/bin(/.*)?"
  semanage fcontext -a -t httpd_sys_content_t "${ROOT}/frontend/dist(/.*)?" 2>/dev/null || \
    semanage fcontext -m -t httpd_sys_content_t "${ROOT}/frontend/dist(/.*)?"
  semanage fcontext -a -t httpd_sys_content_t "${ROOT}/ssl(/.*)?" 2>/dev/null || \
    semanage fcontext -m -t httpd_sys_content_t "${ROOT}/ssl(/.*)?"
  semanage fcontext -a -t httpd_log_t "${ROOT}/logs(/.*)?" 2>/dev/null || \
    semanage fcontext -m -t httpd_log_t "${ROOT}/logs(/.*)?"
  restorecon -Rv "$ROOT/backend/.venv/bin" "$ROOT/frontend/dist" "$ROOT/ssl" "$ROOT/logs" >/dev/null
  echo "SELINUX_CONTEXT_OK"
fi

# 3. systemd backend service (127.0.0.1:8100)
cp "$ROOT/deploy/wise-ivr-studio.service" /etc/systemd/system/wise-ivr-studio.service
systemctl daemon-reload
systemctl enable wise-ivr-studio.service >/dev/null 2>&1
systemctl restart wise-ivr-studio.service
sleep 2
systemctl is-active --quiet wise-ivr-studio.service && echo "SYSTEMD_ACTIVE_OK" || (journalctl -u wise-ivr-studio.service -n 30 --no-pager; exit 1)

# 4. Nginx config (additive conf only + nginx -t + graceful reload, zero downtime for :9443)
cp "$ROOT/deploy/nginx-wise-ivr-studio.conf" /etc/nginx/conf.d/wise-ivr-studio.conf
nginx -t
systemctl reload nginx
echo "NGINX_RELOADED_OK"

# 5. firewalld rich-rules for 9444 matching existing 9443 policy (+ EMS 150.50.10.101)
if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
  for subnet in 10.62.130.0/24 10.62.146.0/24 150.50.10.101; do
    rule="rule family=\"ipv4\" source address=\"${subnet}\" port port=\"9444\" protocol=\"tcp\" accept"
    if ! firewall-cmd --permanent --query-rich-rule="$rule" >/dev/null 2>&1; then
      firewall-cmd --permanent --add-rich-rule="$rule" >/dev/null
    fi
  done
  firewall-cmd --reload >/dev/null
  echo "FIREWALL_9444_OK"
fi

# 6. Verify existing :9443 untouched + new :9444 healthy
curl -sk --max-time 5 https://127.0.0.1:9444/api/system/health && echo ""
curl -skI --max-time 5 https://127.0.0.1:9443/ | head -n 1
