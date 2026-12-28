# Reference values for the pre-specified subgroup difference (#258 slice S4), computed in R,
# independently of the TypeScript code and of statsmodels.
#
#   Rscript scripts/stats_refs_s4.R
#
# The Wilson limits of each group come from base R, stats::prop.test(x, n, correct = FALSE)$conf.int
# (the Wilson score interval, full precision), checked against PropCIs::scoreci (CRAN PropCIs 0.3-0,
# which rounds its limits to 4 decimals). They are combined by Newcombe's hybrid score rule (Newcombe
# 1998, Stat Med 17:873, method 10). PropCIs::diffscoreci is a different interval (the Mee /
# Miettinen-Nurminen score interval), so it is not the reference here. Checked with R 4.3.3.
#   L = D - sqrt((p1 - l1)^2 + (u2 - p2)^2),  U = D + sqrt((u1 - p1)^2 + (p2 - l2)^2)
suppressPackageStartupMessages(library(PropCIs))

wil <- function(x, n, conf) {
  ci <- as.numeric(suppressWarnings(prop.test(x, n, correct = FALSE, conf.level = conf))$conf.int)
  ci4 <- as.numeric(scoreci(x, n, conf.level = conf)$conf.int)
  stopifnot(abs(ci - ci4) <= 5.0001e-5)
  c(if (x == 0) 0 else ci[1], if (x == n) 1 else ci[2])
}

newcombe10 <- function(x1, n1, x2, n2, conf) {
  p1 <- x1 / n1; p2 <- x2 / n2
  w1 <- wil(x1, n1, conf); w2 <- wil(x2, n2, conf)
  d <- p1 - p2
  c(d, max(-1, d - sqrt((p1 - w1[1])^2 + (w2[2] - p2)^2)), min(1, d + sqrt((w1[2] - p1)^2 + (p2 - w2[1])^2)))
}

cases <- list(
  # Newcombe 1998 Table II, at 95 percent.
  c(56, 70, 48, 80, 0.95), c(9, 10, 3, 10, 0.95), c(6, 7, 2, 7, 0.95), c(5, 56, 0, 29, 0.95),
  c(0, 10, 0, 20, 0.95), c(0, 10, 0, 10, 0.95), c(10, 10, 0, 20, 0.95), c(10, 10, 0, 10, 0.95),
  # The same tables the other way round, and at 90 percent (a TOST at 5 percent per side).
  c(48, 80, 56, 70, 0.95), c(3, 10, 9, 10, 0.95), c(56, 70, 48, 80, 0.90), c(0, 10, 0, 10, 0.90),
  # Subgroup-sized tables.
  c(41, 50, 45, 50, 0.95), c(27, 30, 28, 30, 0.95), c(120, 150, 131, 150, 0.95)
)
cat("[\n")
for (i in seq_along(cases)) {
  k <- cases[[i]]
  r <- newcombe10(k[1], k[2], k[3], k[4], k[5])
  cat(sprintf("  [%d, %d, %d, %d, %.2f, %.12f, %.12f, %.12f]%s\n", k[1], k[2], k[3], k[4], 1 - k[5], r[1], r[2], r[3],
              if (i < length(cases)) "," else ""))
}
cat("]\n")
