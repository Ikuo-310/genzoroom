FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:stable-alpine
RUN apk add --no-cache python3
COPY nginx_start.py /opt/genzoroom/nginx_start.py
COPY nginx.conf /etc/nginx/nginx.conf
COPY --from=build /app/dist /usr/share/nginx/html
USER nginx
EXPOSE 3190
ENTRYPOINT ["python3", "/opt/genzoroom/nginx_start.py", "nginx"]
CMD ["-g", "daemon off;"]
