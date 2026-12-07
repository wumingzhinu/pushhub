# PushHub 自建服务端（多阶段构建，产物约 15MB）
FROM rust:1.100-slim AS build
WORKDIR /src
COPY . .
RUN cargo build --release -p relay-server

FROM debian:stable-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/target/release/pushhub-server /usr/local/bin/pushhub-server
ENV PUSHHUB_PORT=8080
VOLUME ["/data"]
EXPOSE 8080
ENTRYPOINT ["pushhub-server", "--db", "/data/pushhub.db", "--port", "8080"]
