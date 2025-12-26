FROM nginx:stable-alpine

# Remove default html
RUN rm -rf /usr/share/nginx/html/*

# Copy your static site
COPY web/ /usr/share/nginx/html/

# Cloud Run listens on 8080 by default
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]
