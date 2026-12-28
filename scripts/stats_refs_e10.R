# Reference values for PPV and NPV at a declared prevalence (#288 E10), computed in R,
# independently of the TypeScript code.
#
#   R_LIBS=path/to/lib Rscript scripts/stats_refs_e10.R
#
# Writes tests/fixtures/predictive-values/refs.json. Checked with R 4.3.3 and the CRAN packages
# bdpv 1.4 and jsonlite 2.1.0. bdpv installs from CRAN as plain R (no compiler needed).
# DTComPair would not install here (its dependency gee needs gfortran); it is not needed, as bdpv
# implements the intervals of the paper itself.
#
# - PPV = Se p / (Se p + (1 - Sp)(1 - p)) and NPV = Sp (1 - p) / (Sp (1 - p) + (1 - Se) p), in base R.
# - The logit intervals of Mercaldo, Lau & Zhou (2007, Stat Med 26:2170): bdpv::BDtest, two-sided,
#   which uses the plain logit interval when every count of the 2 x 2 table is above 0 and the
#   adjusted logit interval (Se and Sp as (x + z^2/2) / (n + z^2), n as n + z^2) when one is 0.
#   Both are also written out by hand in base R from the paper's formulas, and must agree with bdpv
#   to 1e-12.
# - The study's own PPV and NPV with their Wilson intervals: stats::prop.test(correct = FALSE).
#
# The tables: the results engine's fixture (tests/fixtures/results-engine/units.json, Product A at
# 0.5 and Product B at 0.4, both failure rules: under intention-to-diagnose an exam with no output
# is a miss when the reference is positive and a false alarm when it is negative), the Ki-67 table of
# tests/fixtures/continuous-agreement/ki67.csv at 5% (5 or less is below) and 30% (30 or more is
# above), both failure rules, the HER2 table of tests/fixtures/ordinal-agreement/her2.csv (#288 E3,
# an ordinal scale 0, 1+, 2+, 3+) at 1+ and at 3+ (that level or higher is above), both failure
# rules, and hand-made tables with a count of 0.
suppressPackageStartupMessages({
  library(bdpv)
  library(jsonlite)
})

out_dir <- "tests/fixtures/predictive-values"
dir.create(out_dir, showWarnings = FALSE, recursive = TRUE)
prevalences <- c(0.005, 0.08, 0.25)

ppv_at <- function(se, sp, p) se * p / (se * p + (1 - sp) * (1 - p))
npv_at <- function(se, sp, p) sp * (1 - p) / (sp * (1 - p) + (1 - se) * p)
expit <- function(x) exp(x) / (1 + exp(x))

# Mercaldo, Lau & Zhou (2007) by hand, for the check against bdpv.
by_hand <- function(tp, fn, fp, tn, p, conf) {
  z <- qnorm(1 - (1 - conf) / 2)
  k <- if (min(tp, fn, fp, tn) == 0) z^2 else 0
  n1 <- tp + fn + k
  n0 <- fp + tn + k
  se <- (tp + k / 2) / n1
  sp <- (tn + k / 2) / n0
  lp <- log(se * p / ((1 - sp) * (1 - p)))
  vp <- (1 - se) / (se * n1) + sp / ((1 - sp) * n0)
  ln <- log(sp * (1 - p) / ((1 - se) * p))
  vn <- se / ((1 - se) * n1) + (1 - sp) / (sp * n0)
  list(ppv = expit(lp + c(-1, 1) * z * sqrt(vp)), npv = expit(ln + c(-1, 1) * z * sqrt(vn)))
}

wil <- function(x, n, conf) {
  if (n == 0) return(NULL)
  ci <- as.numeric(suppressWarnings(prop.test(x, n, correct = FALSE, conf.level = conf))$conf.int)
  c(if (x == 0) 0 else ci[1], if (x == n) 1 else ci[2])
}

table_refs <- function(name, tp, fn, fp, tn, conf = 0.95) {
  se <- tp / (tp + fn)
  sp <- tn / (fp + tn)
  at <- lapply(prevalences, function(p) {
    bd <- BDtest(matrix(c(tp, fn, fp, tn), 2), pr = p, conf.level = conf)$PPVNPVDAT
    h <- by_hand(tp, fn, fp, tn, p, conf)
    # Rows of PPVNPVDAT: NPV, then PPV; columns 3 and 4: the two-sided limits.
    ppv_ci <- as.numeric(bd[2, 3:4])
    npv_ci <- as.numeric(bd[1, 3:4])
    stopifnot(max(abs(ppv_ci - h$ppv)) < 1e-12, max(abs(npv_ci - h$npv)) < 1e-12)
    list(prevalence = p, ppv = ppv_at(se, sp, p), npv = npv_at(se, sp, p), ppvLogit = ppv_ci, npvLogit = npv_ci,
         method = if (min(tp, fn, fp, tn) == 0) "adjusted-logit" else "logit")
  })
  list(name = name, tp = tp, fn = fn, fp = fp, tn = tn, conf = conf, sensitivity = se, specificity = sp,
       studyPpv = tp / (tp + fp), studyPpvWilson = wil(tp, tp + fp, conf),
       studyNpv = tn / (tn + fn), studyNpvWilson = wil(tn, tn + fn, conf), at = at)
}

# The results engine's fixture: 60 exams.
units <- fromJSON("tests/fixtures/results-engine/units.json", simplifyVector = FALSE)
engine_table <- function(product, threshold, rule) {
  tp <- fn <- fp <- tn <- 0
  for (u in units) {
    pos <- u$reference$positive
    if (is.null(pos)) next
    s <- u$scores[[product]]
    if (is.null(s)) {
      if (rule == "exclude") next
      call <- !pos
    } else call <- s >= threshold
    if (pos && call) tp <- tp + 1 else if (pos) fn <- fn + 1 else if (call) fp <- fp + 1 else tn <- tn + 1
  }
  table_refs(sprintf("engine %s %s", product, rule), tp, fn, fp, tn)
}

# The Ki-67 table: 21 slides.
ki <- read.csv("tests/fixtures/continuous-agreement/ki67.csv", na.strings = "")
ki67_table <- function(cut, equal_goes, rule) {
  up <- function(v) if (equal_goes == "upper") v >= cut else v > cut
  tp <- fn <- fp <- tn <- 0
  for (i in seq_len(nrow(ki))) {
    r <- ki$reference[i]
    if (is.na(r)) next
    s <- ki$product[i]
    a <- up(r)
    if (is.na(s)) {
      if (rule == "exclude") next
      b <- !a
    } else b <- up(s)
    if (a && b) tp <- tp + 1 else if (a) fn <- fn + 1 else if (b) fp <- fp + 1 else tn <- tn + 1
  }
  table_refs(sprintf("ki67 %s %s", cut, rule), tp, fn, fp, tn)
}

# The HER2 table: grades on the ordinal scale 0 < 1+ < 2+ < 3+; a cut-off is a level, and that level
# or higher is the upper side.
her2 <- read.csv("tests/fixtures/ordinal-agreement/her2.csv", na.strings = "", colClasses = "character")
her2_levels <- c("0", "1+", "2+", "3+")
her2_table <- function(cut, rule) {
  k <- match(cut, her2_levels)
  tp <- fn <- fp <- tn <- 0
  for (i in seq_len(nrow(her2))) {
    r <- her2$reference[i]
    if (is.na(r)) next
    a <- match(r, her2_levels) >= k
    s <- her2$product[i]
    if (is.na(s)) {
      if (rule == "exclude") next
      b <- !a
    } else b <- match(s, her2_levels) >= k
    if (a && b) tp <- tp + 1 else if (a) fn <- fn + 1 else if (b) fp <- fp + 1 else tn <- tn + 1
  }
  table_refs(sprintf("her2 %s %s", cut, rule), tp, fn, fp, tn)
}

tables <- list(
  engine_table("Product A", 0.5, "intention-to-diagnose"),
  engine_table("Product A", 0.5, "exclude"),
  engine_table("Product B", 0.4, "intention-to-diagnose"),
  engine_table("Product B", 0.4, "exclude"),
  ki67_table(5, "lower", "intention-to-diagnose"),
  ki67_table(5, "lower", "exclude"),
  ki67_table(30, "upper", "intention-to-diagnose"),
  ki67_table(30, "upper", "exclude"),
  her2_table("1+", "intention-to-diagnose"),
  her2_table("1+", "exclude"),
  her2_table("3+", "intention-to-diagnose"),
  her2_table("3+", "exclude"),
  table_refs("hand 45 5 10 140", 45, 5, 10, 140),
  table_refs("hand 45 5 10 140 at 90%", 45, 5, 10, 140, conf = 0.90),
  table_refs("hand no false positive", 7, 1, 0, 14),
  table_refs("hand no miss", 9, 0, 3, 20),
  table_refs("hand no true positive", 0, 6, 2, 30)
)

writeLines(
  toJSON(list(
    generatedBy = "scripts/stats_refs_e10.R",
    r = R.version.string,
    bdpv = as.character(packageVersion("bdpv")),
    jsonlite = as.character(packageVersion("jsonlite")),
    prevalences = prevalences,
    tables = tables
  ), auto_unbox = TRUE, digits = NA, pretty = TRUE),
  file.path(out_dir, "refs.json")
)
cat("wrote", file.path(out_dir, "refs.json"), "\n")
