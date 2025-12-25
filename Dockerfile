FROM nginx:stable-alpine

RUN rm -rf /usr/share/nginx/html/*

COPY index.html /usr/share/nginx/html/index.html
COPY sets /usr/share/nginx/html/sets

COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 8080
