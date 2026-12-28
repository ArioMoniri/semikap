# Reference values for ordinal agreement on a scored endpoint (#288 E3), computed in R,
# independently of the TypeScript code.
#
#   PSYCH_R=path/to/psych/R Rscript scripts/stats_refs_e3.R
#
# Reads tests/fixtures/ordinal-agreement/{her2,gleason}.csv (made-up tables of grades) and writes
# tests/fixtures/ordinal-agreement/refs.json. Checked with R 4.3.3, irr 0.85, jsonlite 2.1.0 and
# psych 2.6.9's cohen.kappa. psych itself needs mnormt and nlme, which would not build here (no
# Fortran compiler), so its self-contained source files R/kappa.R and R/matrix.addition.R (`tr`,
# `%+%`), from the CRAN tarball psych_2.6.9.tar.gz, are sourced instead.
#
# - Cohen's kappa, unweighted, and weighted kappa with linear ("equal") and quadratic ("squared")
#   weights: irr::kappa2, on the grades as factors with every level of the plan's scale.
# - The same three from psych::cohen.kappa on the k x k table, with its asymptotic variances
#   (Fleiss, Cohen & Everitt 1969) and the interval kappa +/- z sqrt(var).
# - Agreement at each cut-off: Wilson score intervals from stats::prop.test(correct = FALSE), as in E2.
suppressPackageStartupMessages({
  library(irr)
  library(jsonlite)
})
psych <- Sys.getenv("PSYCH_R")
source(file.path(psych, "matrix.addition.R"))
source(file.path(psych, "kappa.R"))

dir <- "tests/fixtures/ordinal-agreement"
conf <- 0.95

wil <- function(x, n) {
  if (n == 0) return(list(x = x, n = n, estimate = NULL, low = NULL, high = NULL))
  ci <- as.numeric(suppressWarnings(prop.test(x, n, correct = FALSE, conf.level = conf))$conf.int)
  list(x = x, n = n, estimate = x / n, low = if (x == 0) 0 else ci[1], high = if (x == n) 1 else ci[2])
}

kappas <- function(ref, prod, levels) {
  k <- length(levels)
  rf <- factor(ref, levels = levels)
  pf <- factor(prod, levels = levels)
  ratings <- data.frame(prod = pf, ref = rf)
  tab <- table(pf, rf)  # rows: product, columns: reference
  agree_w <- function(e) 1 - abs(outer(1:k, 1:k, "-"))^e / (k - 1)^e
  out <- list(table = unname(lapply(seq_len(k), function(i) as.integer(tab[i, ]))))
  for (w in list(list(name = "unweighted", irr = "unweighted", e = NA),
                 list(name = "linear", irr = "equal", e = 1),
                 list(name = "quadratic", irr = "squared", e = 2))) {
    est <- kappa2(ratings, weight = w$irr)$value
    if (is.na(w$e)) {
      ck <- suppressWarnings(cohen.kappa(unclass(tab), alpha = 1 - conf))
      v <- ck$var.kappa
      stopifnot(abs(ck$kappa - est) < 1e-12)
    } else {
      ck <- suppressWarnings(cohen.kappa(unclass(tab), w = agree_w(w$e), alpha = 1 - conf))
      v <- ck$var.weighted
      stopifnot(abs(ck$weighted.kappa - est) < 1e-12)
    }
    z <- qnorm(1 - (1 - conf) / 2)
    out[[w$name]] <- list(kappa = est, se = sqrt(v), low = est - z * sqrt(v), high = est + z * sqrt(v))
  }
  out
}

cutoffs <- function(ref, prod, levels, cuts) {
  rank <- function(v) match(v, levels)
  lapply(cuts, function(cut) {
    r0 <- rank(cut)
    has_ref <- !is.na(ref)
    r <- rank(ref[has_ref])
    p <- rank(prod[has_ref])
    rule <- function(name) {
      keep <- if (name == "exclude") !is.na(p) else rep(TRUE, length(r))
      ru <- r[keep] >= r0
      pu <- ifelse(is.na(p[keep]), !ru, p[keep] >= r0)
      list(
        upperUpper = sum(ru & pu), upperLower = sum(ru & !pu), lowerUpper = sum(!ru & pu), lowerLower = sum(!ru & !pu),
        sensitivity = wil(sum(ru & pu), sum(ru)),
        specificity = wil(sum(!ru & !pu), sum(!ru)),
        overallAgreement = wil(sum(ru == pu), length(ru))
      )
    }
    list(cutoff = cut, analyses = list(`intention-to-diagnose` = rule("intention-to-diagnose"), exclude = rule("exclude")))
  })
}

sets <- list(
  her2 = list(file = "her2.csv", levels = c("0", "1+", "2+", "3+"), cuts = c("1+", "3+")),
  gleason = list(file = "gleason.csv", levels = as.character(1:5), cuts = c("2", "4"))
)

out <- list(
  r = R.version.string,
  packages = list(irr = as.character(packageVersion("irr")), psych = "2.6.9 (R/kappa.R and R/matrix.addition.R sourced)",
                  jsonlite = as.character(packageVersion("jsonlite"))),
  alpha = 1 - conf
)
for (name in names(sets)) {
  s <- sets[[name]]
  t <- read.csv(file.path(dir, s$file), na.strings = "", colClasses = "character")
  both <- !is.na(t$reference) & !is.na(t$product)
  out[[name]] <- c(list(pairs = sum(both)), kappas(t$reference[both], t$product[both], s$levels),
                   list(cutoffs = cutoffs(t$reference, t$product, s$levels, s$cuts)))
}
write_json(out, file.path(dir, "refs.json"), digits = I(17), auto_unbox = TRUE, pretty = TRUE)
