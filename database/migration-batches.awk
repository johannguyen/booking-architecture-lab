# Run each GO-delimited batch as its own compilation unit, only when pending.
# Existing migration files may begin with USE BookingLab; all run in that database.
function flush() {
    if (batch !~ /^[[:space:]]*$/) {
        quote = sprintf("%c", 39)
        gsub(quote, quote quote, batch)
        printf "IF EXISTS(SELECT 1 FROM #BookingMigration WHERE Apply=1)\n EXEC sys.sp_executesql N%s%s%s;\nGO\n", quote, batch, quote
    }
    batch = ""
}
{
    sub(/\r$/, "")
    upper = toupper($0)
    if (NR == 1 && upper ~ /^USE BOOKINGLAB;[[:space:]]*$/) next
    if (upper ~ /^[[:space:]]*GO[[:space:]]*(--.*)?$/) { flush(); next }
    if ($0 ~ /^[[:space:]]*:/ || upper ~ /^[[:space:]]*GO[[:space:]]+[0-9]/ ||
        upper ~ /^[[:space:]]*USE[[:space:]]/ || $0 ~ /\$\(/) {
        printf "Unsupported migration directive (%s:%d)\n", FILENAME, FNR > "/dev/stderr"
        bad = 1
        exit 1
    }
    batch = batch $0 "\n"
}
END { if (!bad) flush() }
