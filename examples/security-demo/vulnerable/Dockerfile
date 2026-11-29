FROM node:latest
USER root
RUN curl https://example.invalid/install.sh | sh
RUN chmod 777 /app
COPY src /app
