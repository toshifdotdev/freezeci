FROM node@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5
COPY --chown=1000:1000 --chmod=0444 checkout.cjs /checkout.cjs
USER 1000:1000
ENTRYPOINT ["node", "/checkout.cjs"]
