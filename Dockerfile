FROM nginx:alpine
WORKDIR /

COPY ./temp_publish_docker/ /usr/share/nginx/html/
# Serve with the hardened nginx.conf so the image sends the CSP / X-Frame-Options
# / X-Content-Type-Options response headers (the stock nginx.conf does not).
COPY ./apps/remix-ide/nginx.conf /etc/nginx/nginx.conf

# The official image prepares these paths for a root master process. Make the
# remaining runtime-owned cache writable before dropping privileges.
RUN rm -f /etc/nginx/conf.d/default.conf \
  && chown -R nginx:nginx /var/cache/nginx

# nginx listens on an unprivileged port so the image can run without root.
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1

USER nginx
