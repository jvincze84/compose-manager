#!/bin/bash

docker-compose -p cmp-mgr-tst down
echo "Press ctrl+c to skip start"
read
docker-compose -p cmp-mgr-tst up --build -d
