FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY BankLab.csproj ./
RUN dotnet restore
COPY . ./
RUN dotnet publish --no-restore -warnaserror -c Release -o /output

FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app
COPY --from=build /output/ ./
EXPOSE 8080
USER $APP_UID
ENTRYPOINT ["dotnet","BankLab.dll"]
