FROM rust:1.93-bookworm AS build
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY src ./src
RUN cargo build --release --locked

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 booking \
    && useradd --system --uid 10001 --gid booking --no-create-home booking
COPY --from=build /app/target/release/booking-rust /usr/local/bin/booking-api
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/booking-api"]
